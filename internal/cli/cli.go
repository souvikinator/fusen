// Package cli is the fusen command line.
package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/update"
)

// Env is everything a command touches outside itself.
type Env struct {
	Stdin            io.Reader
	StdinIsTerminal  bool
	Stdout           io.Writer
	StdoutIsTerminal bool
	Stderr           io.Writer
	StderrIsTerminal bool
	Getenv           func(string) string
	Cwd              string
	Parent           int
	Home             string
	Executable       string
	Version          string
	Detach           func(dir, logFile string, args ...string) error
	// RunSelf runs fusen with args and waits for it to exit.
	RunSelf    func(ctx context.Context, args ...string) error
	Site       string
	Clients    map[string]string
	ReleaseKey string
}

type app struct {
	env    Env
	cfg    config.Config
	client *client.Client
	logins *login.Logins
	paint  painter
	spin   spinFunc
}

func (a *app) load(*cobra.Command, []string) error {
	cfg, err := config.FromEnv(a.env.Getenv, a.env.Home)
	if err != nil {
		return err
	}
	a.cfg, a.client, a.logins = cfg, client.New(cfg), login.New(cfg, a.env.Clients, a.env.Getenv)
	return nil
}

func (a *app) interactive() bool { return a.env.StdinIsTerminal && a.env.StdoutIsTerminal }

func (a *app) printf(format string, args ...any) {
	_, _ = fmt.Fprintf(a.env.Stdout, format, args...)
}

const (
	failOpenKey = "failOpen"
	// noUpdateLineKey marks a command whose output something else reads, or that says by itself that a release is out.
	noUpdateLineKey = "noUpdateLine"
)

const rootLong = "fusen: comment on agent-made HTML; comments go back to the same agent session."

const envNotes = `
Environment variables:
  FUSEN_PORT          the owner's port (default 4747)
  FUSEN_GUEST_PORT    the guest port (default 4748)
  FUSEN_CONTENT_PORT  the content port (default 4749)
  FUSEN_HOME          where fusen keeps its files (default ~/.fusen)
  FUSEN_SESSION       the agent session, if the agent doesn't say
  FUSEN_NO_BROWSER=1  open never starts a browser
  FUSEN_LISTEN_WAIT   seconds a listener waits for comments to hand to its agent
  FUSEN_UPDATE_URL    where releases are looked up (default fusen's GitHub releases)
  FUSEN_NO_UPDATE_CHECK=1  never look for a new release by itself
  CLOUDFLARE_API_TOKEN     a Cloudflare token to use instead of logging in (for CI)
  GITHUB_TOKEN, GH_TOKEN   a GitHub token to use instead of logging in (for CI)
  NO_COLOR, ACCESSIBLE=1   plain text output, no spinner or picker
`

type exitError struct{ code int }

func (e *exitError) Error() string { return fmt.Sprintf("exit %d", e.code) }

var errUsage = errors.New("wrong arguments")

type failClosedError struct{ error }

func (e failClosedError) Unwrap() error { return e.error }

func failClosed(err error) error {
	if err == nil {
		return nil
	}
	return failClosedError{err}
}

func exactly(count int) cobra.PositionalArgs {
	return func(_ *cobra.Command, args []string) error {
		if len(args) != count {
			return errUsage
		}
		return nil
	}
}

func atMost(count int) cobra.PositionalArgs {
	return func(_ *cobra.Command, args []string) error {
		if len(args) > count {
			return errUsage
		}
		return nil
	}
}

func idArg(pattern *regexp.Regexp) cobra.PositionalArgs {
	return func(_ *cobra.Command, args []string) error {
		if len(args) != 1 || !pattern.MatchString(args[0]) {
			return errUsage
		}
		return nil
	}
}

func needSubcommand(*cobra.Command, []string) error { return errUsage }

func newRoot(ctx context.Context, a *app) *cobra.Command {
	root := &cobra.Command{
		Use:           "fusen",
		Short:         "Comment on agent-made HTML",
		Long:          rootLong,
		Version:       a.env.Version,
		SilenceUsage:  true,
		SilenceErrors: true,
		Args:          unknownCommand,
		RunE:          func(cmd *cobra.Command, _ []string) error { return cmd.Help() },
	}
	root.SetIn(a.env.Stdin)
	root.SetOut(a.env.Stdout)
	root.SetErr(a.env.Stderr)
	root.SetVersionTemplate("fusen {{.Version}}\n")
	root.SetUsageTemplate(root.UsageTemplate() + "{{if not .HasParent}}" + envNotes + "{{end}}")
	root.SetFlagErrorFunc(func(_ *cobra.Command, err error) error { return fmt.Errorf("%w: %w", errUsage, err) })
	root.AddCommand(
		openCmd(ctx, a), replyCmd(ctx, a), listCmd(ctx, a), commentsCmd(ctx, a), sharesCmd(ctx, a),
		connectCmd(ctx, a), disconnectCmd(ctx, a), viewerCmd(a), installCmd(ctx, a), doctorCmd(ctx, a),
		serveCmd(ctx, a), stopCmd(ctx, a), versionCmd(a), updateCmd(ctx, a), hookCmd(ctx, a),
	)
	return root
}

func unknownCommand(_ *cobra.Command, args []string) error {
	if len(args) == 0 {
		return nil
	}
	return fmt.Errorf("%w: unknown command %q, see `fusen help`", errUsage, args[0])
}

func (a *app) configured(cmd *cobra.Command) *cobra.Command {
	cmd.PersistentPreRunE = a.load
	return cmd
}

// Run runs the command line args (without the program name) and returns the exit code.
func Run(ctx context.Context, args []string, env Env) int {
	a := &app{env: env, paint: newPainter(env.StdoutIsTerminal, env.Getenv), spin: newSpin(env)}
	root := newRoot(ctx, a)
	root.SetArgs(append([]string{}, args...))
	cmd, err := root.ExecuteContextC(ctx)
	code := 0
	if err != nil {
		code = a.fail(cmd, err)
	}
	a.sayUpdate(cmd)
	return code
}

// sayUpdate says nothing after a command that ended before its config was loaded.
func (a *app) sayUpdate(cmd *cobra.Command) {
	if !a.cfg.CheckUpdates || isMarked(cmd, noUpdateLineKey) {
		return
	}
	latest, err := update.Cache{File: a.cfg.UpdateFile()}.Known()
	if err != nil {
		_, _ = fmt.Fprintf(a.env.Stderr, "fusen: look for a newer release: %v\n", err)
		return
	}
	if update.IsNewer(latest, a.env.Version) {
		_, _ = fmt.Fprintf(a.env.Stderr, "%s. Agents: tell the user once, and run it with --yes only if they agree.\n", releaseIsOut(latest))
	}
}

func releaseIsOut(version string) string {
	return fmt.Sprintf("fusen %s is out: run `fusen update`", version)
}

func (a *app) fail(cmd *cobra.Command, err error) int {
	exit, ok := errors.AsType[*exitError](err)
	if ok {
		return exit.code
	}
	_, _ = fmt.Fprintf(a.env.Stderr, "fusen: %v\n", err)
	if errors.Is(err, errUsage) {
		_, _ = fmt.Fprintf(a.env.Stderr, "usage: %s\n", usageOf(cmd))
	}
	_, closed := errors.AsType[failClosedError](err)
	if isMarked(cmd, failOpenKey) && !closed {
		return 0
	}
	return 1
}

func usageOf(cmd *cobra.Command) string {
	if !cmd.HasAvailableSubCommands() || !cmd.HasParent() {
		return cmd.UseLine()
	}
	lines := make([]string, 0, len(cmd.Commands()))
	for _, sub := range cmd.Commands() {
		if sub.IsAvailableCommand() {
			lines = append(lines, sub.UseLine())
		}
	}
	return strings.Join(lines, "\n       ")
}

func marks(keys ...string) map[string]string {
	marked := make(map[string]string, len(keys))
	for _, key := range keys {
		marked[key] = key
	}
	return marked
}

func isMarked(cmd *cobra.Command, key string) bool {
	for c := cmd; c != nil; c = c.Parent() {
		if c.Annotations[key] != "" {
			return true
		}
	}
	return false
}
