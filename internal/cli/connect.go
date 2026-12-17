package cli

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/pause"
	"github.com/souvikinator/fusen/internal/token"
)

var workerName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

var (
	errWorkerName   = errors.New("a Worker's name is lowercase letters, digits and dashes, like fusen")
	errOtherWorker  = errors.New("to use a Worker with another name, run `fusen disconnect cloudflare` first")
	errOtherAccount = errors.New("to use another Cloudflare account, run `fusen disconnect cloudflare` first")
	errNotAsking    = errors.New("fusen can't ask questions when its input isn't a terminal")
	errNoAccounts   = errors.New("this Cloudflare login can't deploy to any account")
	errLoggedOutOf  = errors.New("this Cloudflare login can't reach the Worker's account")
	errUnknownAcct  = errors.New("this Cloudflare login can't reach that account")
)

const (
	defaultWorkerName = "fusen"
	healthEvery       = 2 * time.Second
	healthUpTo        = 30 * time.Second
)

type connectFlags struct {
	name     string
	account  string
	clientID string
	yes      bool
	replace  bool
}

type healthWait struct {
	every time.Duration
	upTo  time.Duration
}

type workerDeployer interface {
	Identity(ctx context.Context) (cloudflare.Identity, error)
	WorkerExists(ctx context.Context, accountID, name string) (bool, error)
	Deploy(ctx context.Context, accountID string, worker cloudflare.Worker, secret string) (string, error)
}

type connector struct {
	a        *app
	deployer workerDeployer
	ask      asker
	wait     healthWait
	ping     func(ctx context.Context, conn *cloudflare.Connection) error
}

func newConnector(a *app, ping func(ctx context.Context, conn *cloudflare.Connection) error) *connector {
	return &connector{
		a:        a,
		deployer: cloudflare.NewDeployer(cloudflare.API, a.logins.Tokens(login.Cloudflare)),
		ask:      newAsker(a.env),
		wait:     healthWait{every: healthEvery, upTo: healthUpTo},
		ping:     ping,
	}
}

func connectCmd(ctx context.Context, a *app) *cobra.Command {
	var flags connectFlags
	cloudflareCmd := &cobra.Command{
		Use:   "cloudflare",
		Short: "Log in to Cloudflare and deploy fusen's Worker to your account",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			_, err := a.signIn(ctx, login.Cloudflare, flags.clientID)
			if err != nil {
				return err
			}
			return newConnector(a, pingWorker).connect(ctx, flags)
		},
	}
	set := cloudflareCmd.Flags()
	set.StringVar(&flags.name, "name", "", "the Worker's name in your Cloudflare account (asked if not given)")
	set.StringVar(&flags.account, "account", "", "the Cloudflare account's id (asked if not given)")
	set.BoolVar(&flags.yes, "yes", false, "deploy without asking to confirm")
	set.BoolVar(&flags.replace, "replace", false, "deploy over a Worker that already has the name")
	clientFlag(cloudflareCmd, &flags.clientID)
	cmd := &cobra.Command{
		Use:   "connect",
		Short: "Log in to Cloudflare or GitHub, to publish beyond the wifi",
		Args:  exactly(0),
		RunE:  needSubcommand,
	}
	cmd.AddCommand(cloudflareCmd, connectGistCmd(ctx, a))
	return a.configured(cmd)
}

func (c *connector) connect(ctx context.Context, flags connectFlags) error {
	file := c.a.cfg.CloudflareFile()
	conn, err := workerToDeploy(file, flags.name)
	if err != nil {
		return err
	}
	picked, email, err := c.chooseAccount(ctx, &conn, flags.account)
	if err != nil {
		return err
	}
	c.a.printf("Cloudflare account: %s (%s)\n", picked.Name, email)
	conn.AccountID, conn.AccountName = picked.ID, picked.Name
	err = c.chooseName(ctx, &conn, &flags, conn.URL != "")
	if err != nil {
		return err
	}
	confirmed, err := c.confirm(ctx, &conn, flags.yes)
	if err != nil {
		return err
	}
	if !confirmed {
		c.a.printf("Cancelled. Nothing was deployed.\n")
		return nil
	}
	c.a.printf("Deploying %q to %s…\n", conn.Name, conn.AccountName)
	err = c.deployWorker(ctx, &conn)
	if err != nil {
		return err
	}
	c.a.printf("\nConnected: %s\n", conn.URL)
	err = c.waitForWorker(ctx, &conn)
	if err != nil {
		c.a.printf("The Worker isn't answering yet: %v\nCheck again with `fusen doctor`, or see its logs: %s\n",
			err, workerDashboard(&conn))
	}
	return nil
}

func (c *connector) deployWorker(ctx context.Context, conn *cloudflare.Connection) error {
	worker := cloudflare.Worker{Name: conn.Name, Version: c.a.env.Version, Site: c.a.env.Site}
	var address string
	err := c.a.spin(ctx, "Uploading the Worker…", func(ctx context.Context) error {
		var deployErr error
		address, deployErr = c.deployer.Deploy(ctx, conn.AccountID, worker, conn.Secret)
		return deployErr
	})
	if err != nil {
		return err
	}
	conn.URL = address
	return cloudflare.Save(c.a.cfg.CloudflareFile(), conn)
}

func (c *connector) chooseAccount(ctx context.Context, conn *cloudflare.Connection, asked string) (cloudflare.Account, string, error) {
	if asked != "" && conn.AccountID != "" && asked != conn.AccountID {
		return cloudflare.Account{}, "", fmt.Errorf("the Worker %q is in %s: %w", conn.Name, conn.Account(), errOtherAccount)
	}
	var identity cloudflare.Identity
	err := c.a.spin(ctx, "Finding your Cloudflare accounts…", func(ctx context.Context) error {
		var findErr error
		identity, findErr = c.deployer.Identity(ctx)
		return findErr
	})
	if err != nil {
		return cloudflare.Account{}, "", err
	}
	want := cmp.Or(conn.AccountID, asked)
	if want != "" {
		account, findErr := findAccount(identity.Accounts, want, conn)
		return account, identity.Email, findErr
	}
	account, err := c.pickAccount(ctx, identity.Accounts)
	return account, identity.Email, err
}

func findAccount(accounts []cloudflare.Account, want string, conn *cloudflare.Connection) (cloudflare.Account, error) {
	for _, account := range accounts {
		if account.ID == want {
			return account, nil
		}
	}
	if conn.AccountID != "" {
		return cloudflare.Account{}, fmt.Errorf("%w: the Worker %q is in %s (%s); log in as someone who can, "+
			"after `fusen disconnect cloudflare`", errLoggedOutOf, conn.Name, conn.Account(), want)
	}
	return cloudflare.Account{}, fmt.Errorf("%w (%s). It can use:\n%s", errUnknownAcct, want, accountList(accounts))
}

func (c *connector) pickAccount(ctx context.Context, accounts []cloudflare.Account) (cloudflare.Account, error) {
	switch {
	case len(accounts) == 0:
		return cloudflare.Account{}, errNoAccounts
	case len(accounts) == 1:
		return accounts[0], nil
	case !c.a.interactive():
		return cloudflare.Account{}, fmt.Errorf("%w: pick one with --account:\n%s", errNotAsking, accountList(accounts))
	}
	labels := make([]string, len(accounts))
	for i, account := range accounts {
		labels[i] = account.Name + "  (" + account.ID + ")"
	}
	picked, err := c.ask.choose(ctx, "Cloudflare account", labels)
	if err != nil {
		return cloudflare.Account{}, err
	}
	return accounts[picked], nil
}

func accountList(accounts []cloudflare.Account) string {
	var list strings.Builder
	for _, account := range accounts {
		fmt.Fprintf(&list, "  %s  %s\n", account.ID, account.Name)
	}
	return list.String()
}

func workerDashboard(conn *cloudflare.Connection) string {
	return "https://dash.cloudflare.com/" + url.PathEscape(conn.AccountID) + "/workers/services/view/" +
		url.PathEscape(conn.Name) + "/production"
}

type nameTakenError struct {
	name    string
	account string
}

func (e *nameTakenError) Error() string {
	return fmt.Sprintf("%q is already used in %s. Pick another name.", e.name, e.account)
}

func (c *connector) chooseName(ctx context.Context, conn *cloudflare.Connection, flags *connectFlags, saved bool) error {
	if saved {
		c.a.printf("Worker: %s\n", conn.Name)
		return nil
	}
	if conn.Name != "" {
		err := c.checkFree(ctx, conn, flags.replace)
		_, taken := errors.AsType[*nameTakenError](err)
		if taken {
			return fmt.Errorf("%w\nTo replace it anyway, say --replace", err)
		}
		return err
	}
	if !c.a.interactive() {
		return fmt.Errorf("%w: give the Worker's name with --name", errNotAsking)
	}
	for {
		name, err := c.ask.text(ctx, "Worker name", defaultWorkerName, checkWorkerName)
		if err != nil {
			return err
		}
		conn.Name = name
		err = c.checkFree(ctx, conn, flags.replace)
		taken, ok := errors.AsType[*nameTakenError](err)
		if ok {
			c.a.printf("%v\n", taken)
			continue
		}
		return err
	}
}

func (c *connector) checkFree(ctx context.Context, conn *cloudflare.Connection, replace bool) error {
	var exists bool
	err := c.a.spin(ctx, "Checking the name…", func(ctx context.Context) error {
		var existsErr error
		exists, existsErr = c.deployer.WorkerExists(ctx, conn.AccountID, conn.Name)
		return existsErr
	})
	if err != nil {
		return err
	}
	if exists && !replace {
		return &nameTakenError{name: conn.Name, account: conn.AccountName}
	}
	return nil
}

func (c *connector) confirm(ctx context.Context, conn *cloudflare.Connection, yes bool) (bool, error) {
	if yes {
		return true, nil
	}
	if !c.a.interactive() {
		return false, fmt.Errorf("%w: say --yes to deploy without asking", errNotAsking)
	}
	return c.ask.confirm(ctx, fmt.Sprintf("Deploy %q to %s?", conn.Name, conn.AccountName))
}

func (c *connector) waitForWorker(ctx context.Context, conn *cloudflare.Connection) error {
	return c.a.spin(ctx, "Waiting for the Worker…", func(ctx context.Context) error { return c.pingUntilUp(ctx, conn) })
}

func (c *connector) pingUntilUp(ctx context.Context, conn *cloudflare.Connection) error {
	ctx, cancel := context.WithTimeout(ctx, c.wait.upTo)
	defer cancel()
	for {
		err := c.ping(ctx, conn)
		if err == nil {
			return nil
		}
		if !pause.For(ctx, c.wait.every) {
			return err
		}
	}
}

func pingWorker(ctx context.Context, conn *cloudflare.Connection) error {
	_, err := cloudflare.NewClient(conn).Info(ctx)
	return err
}

func checkWorkerName(name string) error {
	if !workerName.MatchString(name) {
		return errWorkerName
	}
	return nil
}

func workerToDeploy(file, name string) (cloudflare.Connection, error) {
	conn, err := cloudflare.Load(file)
	switch {
	case errors.Is(err, cloudflare.ErrNotConnected):
		conn = cloudflare.Connection{Name: name, Secret: token.New()}
	case err != nil:
		return cloudflare.Connection{}, err
	case name != "" && name != conn.Name:
		return cloudflare.Connection{}, fmt.Errorf("fusen is connected to the Worker %q: %w", conn.Name, errOtherWorker)
	}
	if conn.Name != "" {
		err = checkWorkerName(conn.Name)
		if err != nil {
			return cloudflare.Connection{}, err
		}
	}
	return conn, nil
}

var errLinksWork = errors.New("nothing changed: say --turn-off or --keep")

func disconnectCmd(ctx context.Context, a *app) *cobra.Command {
	var turnOff, keep bool
	cloudflareCmd := &cobra.Command{
		Use:   "cloudflare",
		Short: "Forget the Cloudflare Worker and login here",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runDisconnect(ctx, a, turnOff, keep) },
	}
	cloudflareCmd.Flags().BoolVar(&turnOff, "turn-off", false, "turn off the links that work on the Worker first")
	cloudflareCmd.Flags().BoolVar(&keep, "keep", false, "leave the links on the Worker working")
	cloudflareCmd.MarkFlagsMutuallyExclusive("turn-off", "keep")
	cmd := &cobra.Command{
		Use:   "disconnect",
		Short: "Forget the Cloudflare Worker or the GitHub login here",
		Args:  exactly(0),
		RunE:  needSubcommand,
	}
	cmd.AddCommand(cloudflareCmd, disconnectGistCmd(a))
	return a.configured(cmd)
}

func runDisconnect(ctx context.Context, a *app, turnOff, keep bool) error {
	conn, err := cloudflare.Load(a.cfg.CloudflareFile())
	if errors.Is(err, cloudflare.ErrNotConnected) {
		a.printf("fusen isn't connected to a Worker.\n")
		return a.logins.Store.Forget(login.Cloudflare)
	}
	if err != nil {
		return err
	}
	links, err := workerLinks(ctx, a)
	if err != nil {
		return err
	}
	if len(links) > 0 && !turnOff && !keep {
		a.printf("%s", linksNotice(&conn, links))
		return errLinksWork
	}
	if turnOff {
		err = turnOffLinks(ctx, a, links)
		if err != nil {
			return err
		}
		links = nil
	}
	return forgetWorker(a, &conn, links)
}

func forgetWorker(a *app, conn *cloudflare.Connection, kept []cloudflare.PageLink) error {
	err := cloudflare.Forget(a.cfg.CloudflareFile())
	if err != nil {
		return err
	}
	err = a.logins.Store.Forget(login.Cloudflare)
	if err != nil {
		return err
	}
	a.printf("Forgot %s and the Cloudflare login.\n", conn.URL)
	if len(kept) > 0 {
		a.printf("Its %s working until they expire or you delete the Worker.\n", counted(len(kept), "link keeps", "links keep"))
	}
	a.printf("The Worker stays in %s until you delete it from its settings: %s\n", conn.Account(), workerDashboard(conn))
	return nil
}

func workerLinks(ctx context.Context, a *app) ([]cloudflare.PageLink, error) {
	var out struct {
		Links []cloudflare.PageLink `json:"links"`
	}
	err := a.spin(ctx, "Finding the links…", func(ctx context.Context) error {
		runErr := a.client.EnsureRunning(ctx, a.env.Executable, a.env.Version)
		if runErr != nil {
			return runErr
		}
		return a.client.Do(ctx, http.MethodGet, "/api/cloudflare/links", nil, &out)
	})
	if err != nil {
		return nil, err
	}
	return out.Links, nil
}

func linksNotice(conn *cloudflare.Connection, links []cloudflare.PageLink) string {
	var notice strings.Builder
	fmt.Fprintf(&notice, "%s on %s:\n", counted(len(links), "link still works", "links still work"), conn.Host())
	for _, link := range links {
		fmt.Fprintf(&notice, "  %s  %s\n", link.Title, link.Link)
	}
	notice.WriteString("\nOnce fusen forgets this Worker it can't turn them off or take their comments.\n" +
		"  fusen disconnect cloudflare --turn-off   turn them off, then disconnect\n" +
		"  fusen disconnect cloudflare --keep       disconnect, and leave them working\n\n")
	return notice.String()
}

func turnOffLinks(ctx context.Context, a *app, links []cloudflare.PageLink) error {
	err := a.spin(ctx, "Turning off the links…", func(ctx context.Context) error {
		for _, link := range links {
			err := a.client.Do(ctx, http.MethodDelete, "/api/pages/"+link.PageID+"/publish/cloudflare", nil, nil)
			if err != nil {
				return fmt.Errorf("turning off %s: %w", link.Link, err)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	a.printf("Turned off %s.\n", counted(len(links), "link", "links"))
	return nil
}

func counted(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}
