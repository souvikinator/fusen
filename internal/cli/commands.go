package cli

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/address"
	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/plain"
	"github.com/souvikinator/fusen/internal/store"
)

var errGoRun = errors.New("this is a `go run` build; build fusen and run install from the binary")

var (
	commentID = regexp.MustCompile(`^c_[0-9a-f]+$`)
	pageID    = regexp.MustCompile(`^p_[0-9a-f]+$`)
	shareID   = regexp.MustCompile(`^s_[0-9a-f]+$`)
)

type openFlags struct {
	title     string
	session   string
	agent     string
	noBrowser bool
}

func openCmd(ctx context.Context, a *app) *cobra.Command {
	var flags openFlags
	cmd := &cobra.Command{
		Use:   "open <file.html>",
		Short: "Open a page for review (starts fusen if needed)",
		Args:  exactly(1),
		RunE:  func(_ *cobra.Command, args []string) error { return runOpen(ctx, a, flags, args[0]) },
	}
	cmd.Flags().StringVar(&flags.title, "title", "", "page title")
	cmd.Flags().StringVar(&flags.session, "session", "", "agent session id")
	cmd.Flags().StringVar(&flags.agent, "agent", "", "agent name")
	cmd.Flags().BoolVar(&flags.noBrowser, "no-browser", false, "don't open a browser")
	return a.configured(cmd)
}

func runOpen(ctx context.Context, a *app, flags openFlags, file string) error {
	if !filepath.IsAbs(file) {
		file = filepath.Join(a.env.Cwd, file)
	}
	envSession, envAgent := agents.FromEnvironment(a.env.Getenv)
	var opened struct {
		Page    store.Page `json:"page"`
		URL     string     `json:"url"`
		Viewers int        `json:"viewers"`
	}
	request := store.OpenRequest{
		File:    filepath.Clean(file),
		Cwd:     a.env.Cwd,
		Title:   flags.title,
		Session: cmp.Or(flags.session, envSession),
		Agent:   cmp.Or(flags.agent, envAgent),
	}
	err := a.spin(ctx, "Opening…", func(ctx context.Context) error {
		runErr := a.client.EnsureRunning(ctx, a.env.Executable, a.env.Version)
		if runErr != nil {
			return runErr
		}
		return a.client.Do(ctx, http.MethodPost, "/api/pages", request, &opened)
	})
	if err != nil {
		return err
	}
	if opened.Viewers == 0 && !flags.noBrowser {
		a.openBrowser(ctx, opened.URL)
	}
	a.printf("Opened %s for review: %s\npage id: %s\n", opened.Page.Title, opened.URL, opened.Page.ID)
	a.printf("The user can now comment on the page. Their comments will reach you automatically when you end your turn;\n")
	a.printf("edit the file to apply changes (the page reloads itself), then answer with `fusen reply <id> \"...\"`.\n")
	a.printf("Only the user resolves threads.\n")
	return nil
}

func startBrowser(ctx context.Context, target string) {
	opener := "xdg-open"
	if runtime.GOOS == "darwin" {
		opener = "open"
	}
	cmd := exec.CommandContext(context.WithoutCancel(ctx), opener, target)
	if cmd.Start() == nil {
		_ = cmd.Process.Release()
	}
}

func replyCmd(ctx context.Context, a *app) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "reply <comment-id> <text>",
		Short: "Answer a thread (the user resolves threads on the page)",
		Args: func(_ *cobra.Command, args []string) error {
			if len(args) < 2 || !commentID.MatchString(args[0]) {
				return errUsage
			}
			return nil
		},
		RunE: func(_ *cobra.Command, args []string) error { return runReply(ctx, a, args[0], args[1:]) },
	}
	cmd.Flags().SetInterspersed(false)
	return a.configured(cmd)
}

func runReply(ctx context.Context, a *app, id string, text []string) error {
	body := map[string]string{"body": strings.Join(text, " ")}
	err := a.client.Do(ctx, http.MethodPost, "/api/comments/"+id+"/reply", body, nil)
	if err != nil {
		return err
	}
	a.printf("replied to %s\n", id)
	return nil
}

var noCommentsMessage = map[handoff.Status]string{
	handoff.StatusNone: "No new comments yet; the review is still open.",
	handoff.StatusIdle: "No pages under review.",
}

func pullCmd(ctx context.Context, a *app) *cobra.Command {
	var session string
	cmd := &cobra.Command{
		Use:   "pull",
		Short: "Print comments waiting for this directory or session",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runPull(ctx, a, session) },
	}
	cmd.Flags().StringVar(&session, "session", "", "agent session id")
	return a.configured(cmd)
}

func runPull(ctx context.Context, a *app, session string) error {
	if !a.client.Alive(ctx) {
		a.printf("No comments (fusen is not running).\n")
		return nil
	}
	envSession, _ := agents.FromEnvironment(a.env.Getenv)
	query := queryString(handoff.Query{Session: cmp.Or(session, envSession), Cwd: a.env.Cwd})
	var result handoff.Result
	err := a.client.Do(ctx, http.MethodGet, "/api/pending?"+query, nil, &result)
	if err != nil {
		return err
	}
	if result.Status != handoff.StatusComments {
		a.printf("%s\n", noCommentsMessage[result.Status])
		return nil
	}
	_, printErr := fmt.Fprintf(a.env.Stdout, "%s\n", result.Text)
	settleErr := settle(ctx, a.client, result, printErr == nil)
	if printErr != nil {
		return errors.Join(fmt.Errorf("print comments: %w", printErr), settleErr)
	}
	return settleErr
}

func doneCmd(ctx context.Context, a *app) *cobra.Command {
	return a.configured(&cobra.Command{
		Use:   "done <page-id>",
		Short: "Close a review from the agent's side",
		Args:  idArg(pageID),
		RunE:  func(_ *cobra.Command, args []string) error { return runDone(ctx, a, args[0]) },
	})
}

func runDone(ctx context.Context, a *app, id string) error {
	err := a.client.Do(ctx, http.MethodPost, "/api/pages/"+id+"/done", struct{}{}, nil)
	if err != nil {
		return err
	}
	a.printf("closed review %s\n", id)
	return nil
}

func listCmd(ctx context.Context, a *app) *cobra.Command {
	return a.configured(&cobra.Command{
		Use:   "list",
		Short: "Pages and their open threads",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runList(ctx, a) },
	})
}

func runList(ctx context.Context, a *app) error {
	if !a.client.Alive(ctx) {
		a.printf("fusen is not running\n")
		return nil
	}
	var listed struct {
		Pages []struct {
			ID          string           `json:"id"`
			Title       string           `json:"title"`
			File        string           `json:"file"`
			Session     string           `json:"session"`
			Status      store.PageStatus `json:"status"`
			URL         string           `json:"url"`
			OpenThreads []struct {
				ID        string              `json:"id"`
				Status    store.CommentStatus `json:"status"`
				Body      string              `json:"body"`
				Withdrawn bool                `json:"withdrawn"`
			} `json:"openThreads"`
		} `json:"pages"`
	}
	err := a.client.Do(ctx, http.MethodGet, "/api/overview", nil, &listed)
	if err != nil {
		return err
	}
	if len(listed.Pages) == 0 {
		a.printf("No pages yet.\n")
	}
	for _, page := range listed.Pages {
		a.printf("%s  [%s]  %s  %s%s\n", page.ID, page.Status, page.Title, address.Base(a.cfg.Port), page.URL)
		owner := ""
		if page.Session != "" {
			owner = "  session " + page.Session
		}
		a.printf("    %s%s\n", page.File, owner)
		for _, thread := range page.OpenThreads {
			body := plain.Clip(plain.Squash(thread.Body), 80)
			if thread.Withdrawn {
				body = "(deleted)"
			}
			a.printf("    %s (%s) %s\n", thread.ID, thread.Status, body)
		}
	}
	return nil
}

func sharesCmd(ctx context.Context, a *app) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "shares",
		Short: "Links that are live on the wifi, and turning one off",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runShares(ctx, a) },
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "revoke <share-id>",
		Short: "Turn off a link that is live on the wifi",
		Args:  idArg(shareID),
		RunE:  func(_ *cobra.Command, args []string) error { return runRevoke(ctx, a, args[0]) },
	})
	return a.configured(cmd)
}

func runShares(ctx context.Context, a *app) error {
	if !a.sharing(ctx) {
		return nil
	}
	return listShares(ctx, a)
}

func runRevoke(ctx context.Context, a *app, id string) error {
	if !a.sharing(ctx) {
		return nil
	}
	err := a.client.Do(ctx, http.MethodDelete, "/api/shares/"+id, nil, nil)
	if err != nil {
		return err
	}
	a.printf("turned off %s\n", id)
	return nil
}

func (a *app) sharing(ctx context.Context) bool {
	alive := a.client.Alive(ctx)
	if !alive {
		a.printf("fusen is not running, so nothing is shared on the wifi.\n")
	}
	return alive
}

func listShares(ctx context.Context, a *app) error {
	var listed struct {
		Shares []struct {
			ID        string      `json:"id"`
			PageID    string      `json:"pageId"`
			Title     string      `json:"title"`
			Link      string      `json:"link"`
			ExpiresAt *store.Time `json:"expiresAt"`
		} `json:"shares"`
		Warning string `json:"warning"`
	}
	err := a.client.Do(ctx, http.MethodGet, "/api/shares", nil, &listed)
	if err != nil {
		return err
	}
	if listed.Warning != "" {
		a.printf("Warning: %s\n", listed.Warning)
	}
	if len(listed.Shares) == 0 {
		a.printf("Nothing is shared on the wifi.\n")
		return nil
	}
	for _, share := range listed.Shares {
		expires := "never expires"
		if share.ExpiresAt != nil {
			expires = "expires " + share.ExpiresAt.Local().Format("Jan 2 15:04")
		}
		a.printf("%s  %s  (%s)\n    %s\n", share.ID, share.Title, expires, share.Link)
	}
	return nil
}

const (
	wakeDaemon = "daemon"
	wakeHold   = "hold"
)

func installCmd(a *app) *cobra.Command {
	var dryRun bool
	var wake string
	cmd := a.configured(&cobra.Command{
		Use:   "install <agent|all>",
		Short: "Wire up claude | codex | opencode | pi | omp",
		Args:  exactly(1),
		RunE:  func(_ *cobra.Command, args []string) error { return runInstall(a, args[0], dryRun, wake) },
	})
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "show what would change")
	names, via := wakeAgents()
	cmd.Flags().StringVar(&wake, "wake", "", names+" only: how an idle session hears comments: "+
		wakeDaemon+" (fusen starts a turn "+via+"; the default) or "+
		wakeHold+" (each turn holds open until comments arrive)")
	return cmd
}

func wakeAgents() (names, via string) {
	drivers := agents.WakeDrivers()
	list := make([]string, len(drivers))
	for i, driver := range drivers {
		list[i] = driver.Name
	}
	via = "from outside the agent"
	if len(drivers) == 1 {
		via = "through " + drivers[0].WakeVia
	}
	return strings.Join(list, ", "), via
}

func runInstall(a *app, target string, dryRun bool, wake string) error {
	selected := agents.Drivers
	if target != "all" {
		driver, ok := agents.Named(target)
		if !ok {
			return fmt.Errorf("%w: fusen doesn't know an agent called %q", errUsage, target)
		}
		selected = []agents.Driver{driver}
	}
	if strings.Contains(a.env.Executable, "go-build") {
		return errGoRun
	}
	if a.env.Home == "" {
		return config.ErrNoHome
	}
	if wake != "" {
		err := chooseWake(a, selected, wake, dryRun)
		if err != nil {
			return err
		}
	}
	var failed error
	for _, driver := range selected {
		failed = errors.Join(failed, installOne(a, driver, dryRun, target == "all"))
	}
	return failed
}

func chooseWake(a *app, selected []agents.Driver, wake string, dryRun bool) error {
	switch {
	case wake != wakeDaemon && wake != wakeHold:
		return fmt.Errorf("%w: --wake is %s or %s", errUsage, wakeDaemon, wakeHold)
	case len(selected) != 1 || !selected[0].CanWake():
		names, _ := wakeAgents()
		return fmt.Errorf("%w: --wake only applies to %s", errUsage, names)
	case dryRun:
		return nil
	}
	settings, err := a.cfg.LoadSettings()
	if err != nil {
		return err
	}
	return a.cfg.SaveSettings(settings.WithHold(selected[0].Name, wake == wakeHold))
}

func (a *app) installContext(dryRun bool) (*agents.InstallContext, error) {
	if a.env.Home == "" {
		return nil, config.ErrNoHome
	}
	return &agents.InstallContext{
		Home:       a.env.Home,
		Getenv:     a.env.Getenv,
		Executable: a.env.Executable,
		Version:    a.env.Version,
		Changes:    &agents.ChangeSet{DryRun: dryRun},
	}, nil
}

func install(driver agents.Driver, in *agents.InstallContext) (note string, err error) {
	note, err = driver.Install(in)
	if err != nil {
		return "", fmt.Errorf("%s: %w", driver.Label, err)
	}
	return note, nil
}

func (a *app) installChanges(driver agents.Driver, dryRun bool) (*agents.ChangeSet, error) {
	in, err := a.installContext(dryRun)
	if err != nil {
		return nil, err
	}
	_, err = install(driver, in)
	if err != nil {
		return nil, err
	}
	return in.Changes, nil
}

func installOne(a *app, driver agents.Driver, dryRun, onlyIfPresent bool) error {
	in, err := a.installContext(dryRun)
	if err != nil {
		return err
	}
	if onlyIfPresent && !driver.Present(in) {
		a.printf("%s: not found, skipped\n", driver.Label)
		return nil
	}
	note, err := install(driver, in)
	if err != nil {
		return err
	}
	suffix := ""
	if dryRun {
		suffix = " (dry run)"
	}
	a.printf("%s%s:\n", driver.Label, suffix)
	for _, line := range in.Changes.Log {
		a.printf("  %s\n", line)
	}
	a.printf("  %s\n", note)
	return printWake(a, driver)
}

func printWake(a *app, driver agents.Driver) error {
	if !driver.CanWake() {
		return nil
	}
	settings, err := a.cfg.LoadSettings()
	if err != nil {
		return err
	}
	if settings.Holds(driver.Name) {
		a.printf("  Idle sessions: each turn holds open until comments arrive (--wake %s for the daemon).\n", wakeDaemon)
		return nil
	}
	a.printf("  Idle sessions: comments start a turn through %s (--wake %s to hold turns open).\n", driver.WakeVia, wakeHold)
	return nil
}

func stopCmd(ctx context.Context, a *app) *cobra.Command {
	return a.configured(&cobra.Command{
		Use:   "stop",
		Short: "Stop the background fusen",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runStop(ctx, a) },
	})
}

func runStop(ctx context.Context, a *app) error {
	var pid int
	err := a.spin(ctx, "Stopping…", func(ctx context.Context) error {
		var stopErr error
		pid, stopErr = a.client.Stop(ctx)
		return stopErr
	})
	if errors.Is(err, client.ErrUnreachable) {
		a.printf("fusen is not running\n")
		return nil
	}
	if err != nil {
		return err
	}
	a.printf("stopped fusen (pid %d)\n", pid)
	return nil
}

func versionCmd(a *app) *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Print the version",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			a.printf("fusen %s\n", a.env.Version)
			return nil
		},
	}
}
