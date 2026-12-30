package cli

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/config"
)

var errGoRun = errors.New("this is a `go run` build; build fusen and run install from the binary")

const targetAll = "all"

// connection is how an agent stands with this fusen.
type connection int

const (
	notConnected connection = iota
	outOfDate
	connected
)

// connectionOf is the one place that decides whether an agent is connected.
func (a *app) connectionOf(driver agents.Driver) (connection, error) {
	changes, err := a.installChanges(driver, true)
	switch {
	case err != nil:
		return notConnected, err
	case changes.Changed == 0:
		return connected, nil
	case changes.Found:
		return outOfDate, nil
	default:
		return notConnected, nil
	}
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

type installer struct {
	a   *app
	ask asker
}

func installCmd(ctx context.Context, a *app) *cobra.Command {
	var dryRun bool
	cmd := a.configured(&cobra.Command{
		Use:   "install [agent|all]",
		Short: "Connect your agents: claude | codex | opencode | pi | omp | hermes",
		Long: "Connect fusen to your coding agents.\n\n" +
			"Without a name it finds the agents on this computer and asks before it connects them.\n" +
			"With a name, or all for every agent it finds, it asks nothing.",
		Args: atMost(1),
		RunE: func(_ *cobra.Command, args []string) error {
			i := &installer{a: a, ask: newAsker(a.env)}
			return i.run(ctx, strings.Join(args, ""), dryRun)
		},
	})
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "show what would change")
	return cmd
}

// run connects the agent called target, every agent found here for targetAll, or for "" those the person says yes to.
func (i *installer) run(ctx context.Context, target string, dryRun bool) error {
	if strings.Contains(i.a.env.Executable, "go-build") {
		return errGoRun
	}
	if target != "" && target != targetAll {
		driver, ok := agents.Named(target)
		if !ok {
			return fmt.Errorf("%w: fusen doesn't know an agent called %q", errUsage, target)
		}
		return i.connect(driver, dryRun)
	}
	waiting, failed := i.find()
	if len(waiting) == 0 {
		return failed
	}
	if target == "" && !dryRun {
		agreed, err := i.confirm(ctx, waiting)
		if err != nil || !agreed {
			return errors.Join(failed, err)
		}
	}
	for _, driver := range waiting {
		failed = errors.Join(failed, i.connect(driver, dryRun))
	}
	return failed
}

// find says which agents are on this computer and returns those that still need connecting.
func (i *installer) find() ([]agents.Driver, error) {
	in, err := i.a.installContext(true)
	if err != nil {
		return nil, err
	}
	var waiting []agents.Driver
	var found []string
	var failed error
	for _, driver := range agents.Drivers {
		if !driver.Present(in) {
			continue
		}
		state, err := i.a.connectionOf(driver)
		switch {
		case err != nil:
			failed = errors.Join(failed, err)
			found = append(found, driver.Label+" (can't be connected)")
			continue
		case state == connected:
			found = append(found, driver.Label+" (already connected)")
			continue
		case state == outOfDate:
			found = append(found, driver.Label+" (out of date)")
		default:
			found = append(found, driver.Label)
		}
		waiting = append(waiting, driver)
	}
	if len(found) == 0 {
		i.a.printf("No agent found. After you install one: fusen install claude   # or %s\n", otherNames())
		return nil, nil
	}
	i.a.printf("Found: %s.\n", strings.Join(found, ", "))
	return waiting, failed
}

func otherNames() string {
	names := make([]string, 0, len(agents.Drivers))
	for _, driver := range agents.Drivers[1:] {
		names = append(names, driver.Name)
	}
	return strings.Join(names, ", ")
}

func (i *installer) confirm(ctx context.Context, waiting []agents.Driver) (bool, error) {
	if !i.a.interactive() {
		i.a.printf("Nothing connected, as there is no terminal to ask in. To connect:\n%s", commandsFor(waiting))
		return false, nil
	}
	question := "Connect them?"
	if len(waiting) == 1 {
		question = "Connect " + waiting[0].Label + "?"
	}
	agreed, err := i.ask.confirm(ctx, question, true)
	if err != nil {
		return false, err
	}
	if !agreed {
		i.a.printf("Nothing connected. To connect later:\n%s", commandsFor(waiting))
	}
	return agreed, nil
}

func commandsFor(drivers []agents.Driver) string {
	var lines strings.Builder
	for _, driver := range drivers {
		lines.WriteString("  fusen install " + driver.Name + "\n")
	}
	return lines.String()
}

func (i *installer) connect(driver agents.Driver, dryRun bool) error {
	in, err := i.a.installContext(dryRun)
	if err != nil {
		return err
	}
	note, err := install(driver, in)
	if err != nil {
		return err
	}
	if dryRun {
		i.a.printf("%s (dry run):\n", driver.Label)
	} else {
		i.a.printf("Connected %s:\n", driver.Label)
	}
	for _, line := range in.Changes.Log {
		i.a.printf("  %s\n", line)
	}
	i.a.printf("  %s\n", note)
	if driver.WakeVia != "" {
		i.a.printf("  Idle sessions: comments start a turn through %s.\n", driver.WakeVia)
	}
	return nil
}
