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
	"slices"
	"strings"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/address"
	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/plain"
	"github.com/souvikinator/fusen/internal/server"
	"github.com/souvikinator/fusen/internal/store"
)

var errGoRun = errors.New("this is a `go run` build; build fusen and run install from the binary")

var (
	commentID = regexp.MustCompile(`^c_[0-9a-f]+$`)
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
	if opened.Page.Session == "" {
		a.printf("No agent session ran this command, so comments on this page won't reach an agent.\n")
		a.printf("Open it from a supported agent's session, or pass --session.\n")
		return nil
	}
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
	var session string
	cmd := &cobra.Command{
		Use:   "reply <comment-id> <text>",
		Short: "Answer a thread (the user resolves threads on the page)",
		Long: "Answer a thread (the user resolves threads on the page).\n\n" +
			"Everything after the comment id is the answer, words that start with a dash included.",
		DisableFlagsInUseLine: true,
		Args: func(_ *cobra.Command, args []string) error {
			if len(args) < 2 || !commentID.MatchString(args[0]) {
				return errUsage
			}
			return nil
		},
		RunE: func(_ *cobra.Command, args []string) error { return runReply(ctx, a, session, args[0], args[1:]) },
	}
	cmd.Flags().StringVar(&session, "session", "", "agent session id")
	// Agents get their session from the environment or their hooks. Hidden, so an agent reading the help
	// doesn't add it after the answer, where it would become part of the answer.
	cmd.Flags().Lookup("session").Hidden = true
	cmd.Flags().SetInterspersed(false)
	return a.configured(cmd)
}

func runReply(ctx context.Context, a *app, session, id string, text []string) error {
	envSession, _ := agents.FromEnvironment(a.env.Getenv)
	query := client.Query(map[string]string{"session": cmp.Or(session, envSession)})
	body := map[string]string{"body": strings.Join(text, " ")}
	err := a.client.Do(ctx, http.MethodPost, "/api/comments/"+id+"/reply?"+query, body, nil)
	if err != nil {
		return err
	}
	a.printf("replied to %s\n", id)
	return nil
}

func listCmd(ctx context.Context, a *app) *cobra.Command {
	var all bool
	cmd := &cobra.Command{
		Use:   "list",
		Short: "Pages and their open threads",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runList(ctx, a, all) },
	}
	cmd.Flags().BoolVar(&all, "all", false, "list every page, not only this session's")
	return a.configured(cmd)
}

func runList(ctx context.Context, a *app, all bool) error {
	return a.showPages(ctx, "list", all, func(pages []server.PageSummary) error {
		for i := range pages {
			a.printPage(&pages[i])
		}
		return nil
	})
}

func commentsCmd(ctx context.Context, a *app) *cobra.Command {
	var all bool
	cmd := &cobra.Command{
		Use:   "comments",
		Short: "Every comment on the pages, in full",
		Long: "Every comment on the pages, in full: replies and resolved threads too, and comments that didn't ask the agent.\n\n" +
			"Reading them hands nothing over: a comment that waits for the agent still reaches it.",
		Args: exactly(0),
		RunE: func(_ *cobra.Command, _ []string) error { return runComments(ctx, a, all) },
	}
	cmd.Flags().BoolVar(&all, "all", false, "the comments on every page, not only this session's")
	return a.configured(cmd)
}

func runComments(ctx context.Context, a *app, all bool) error {
	return a.showPages(ctx, "comments", all, func(pages []server.PageSummary) error {
		found := make([]handoff.PageThreads, len(pages))
		for i := range pages {
			err := a.client.Do(ctx, http.MethodGet, "/api/pages/"+pages[i].ID, nil, &found[i])
			if err != nil {
				return err
			}
		}
		a.printf("%s\n", handoff.FormatThreads(found))
		return nil
	})
}

// showPages has show print the pages a command is about: this session's, or every page with --all or outside a
// session. It says so when there are none, and how to see the others.
func (a *app) showPages(ctx context.Context, command string, all bool, show func([]server.PageSummary) error) error {
	if !a.client.Alive(ctx) {
		a.printf("fusen is not running\n")
		return nil
	}
	var listed server.Overview
	err := a.client.Do(ctx, http.MethodGet, "/api/overview", nil, &listed)
	if err != nil {
		return err
	}
	session, _ := agents.FromEnvironment(a.env.Getenv)
	scoped := session != "" && !all
	pages := listed.Pages
	if scoped {
		pages = slices.DeleteFunc(pages, func(page server.PageSummary) bool { return string(page.Session) != session })
	}
	if len(pages) == 0 {
		if scoped {
			a.printf("This session has no pages. Run `fusen %s --all` to see every page.\n", command)
		} else {
			a.printf("No pages yet.\n")
		}
		return nil
	}
	err = show(pages)
	if err != nil {
		return err
	}
	if scoped {
		a.printf("Showing this session's pages. Run `fusen %s --all` to see every page.\n", command)
	}
	return nil
}

func (a *app) printPage(page *server.PageSummary) {
	a.printf("%s  %s  %s%s\n", page.ID, page.Title, address.Base(a.cfg.Port), page.URL)
	owner := ""
	if page.Session != "" {
		owner = "  session " + string(page.Session)
	}
	a.printf("    %s%s\n", page.File, owner)
	for _, thread := range page.OpenThreads {
		body := plain.Clip(plain.Squash(thread.Body), 80)
		switch {
		case thread.Withdrawn:
			body = "(deleted)"
		case thread.Author == store.AuthorGuest:
			// An agent may run this unasked, and a guest's words must not reach it that way.
			body = "a collaborator's comment: `fusen comments` shows it"
		}
		// An agent checking its work reads this list, so a thread it already answered must say so.
		status := string(thread.Status)
		if thread.Answered {
			status = "answered"
		}
		a.printf("    %s (%s) %s\n", thread.ID, status, body)
	}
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
	var listed server.WifiLinks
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
	for i := range listed.Shares {
		a.printShare(&listed.Shares[i])
	}
	return nil
}

func (a *app) printShare(share *server.WifiLink) {
	expires := "never expires"
	if share.ExpiresAt != nil {
		expires = "expires " + share.ExpiresAt.Local().Format("Jan 2 15:04")
	}
	a.printf("%s  %s  (%s)\n", share.ID, share.Title, expires)
	switch {
	case share.Paused:
		a.printf("    Paused: it only works on the network it was made on.\n")
	case share.Link != "":
		// A link that is neither paused nor there is one the warning above explains.
		a.printf("    %s\n", share.Link)
	}
}

func installCmd(a *app) *cobra.Command {
	var dryRun bool
	cmd := a.configured(&cobra.Command{
		Use:   "install <agent|all>",
		Short: "Wire up claude | codex | opencode | pi | omp | hermes",
		Args:  exactly(1),
		RunE:  func(_ *cobra.Command, args []string) error { return runInstall(a, args[0], dryRun) },
	})
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "show what would change")
	return cmd
}

func runInstall(a *app, target string, dryRun bool) error {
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
	var failed error
	for _, driver := range selected {
		failed = errors.Join(failed, installOne(a, driver, dryRun, target == "all"))
	}
	return failed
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
	if driver.WakeVia != "" {
		a.printf("  Idle sessions: comments start a turn through %s.\n", driver.WakeVia)
	}
	return nil
}

func stopCmd(ctx context.Context, a *app) *cobra.Command {
	var isUpdating bool
	cmd := &cobra.Command{
		Use:   "stop",
		Short: "Stop the background fusen",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			if isUpdating {
				return runStop(ctx, a, a.client.StopToUpdate)
			}
			return runStop(ctx, a, a.client.Stop)
		},
	}
	cmd.Flags().BoolVar(&isUpdating, "updating", false, "say on open pages that fusen is updating, as you start another version next")
	return a.configured(cmd)
}

func runStop(ctx context.Context, a *app, stop func(context.Context) (int, error)) error {
	var pid int
	err := a.spin(ctx, "Stopping…", func(ctx context.Context) error {
		var stopErr error
		pid, stopErr = stop(ctx)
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
	return a.configured(&cobra.Command{
		Use:   "version",
		Short: "Print the version",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			a.printf("fusen %s\n", a.env.Version)
			return nil
		},
	})
}
