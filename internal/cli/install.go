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

var agentNames = strings.Join(agents.Names(), " | ")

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

// foundAgent is an agent on this computer: how it stands with this fusen, or why fusen can't tell.
type foundAgent struct {
	driver agents.Driver
	state  connection
	err    error
}

func (f foundAgent) note() string {
	switch {
	case f.err != nil:
		return " (can't be connected)"
	case f.state == connected:
		return " (already connected)"
	case f.state == outOfDate:
		return " (out of date)"
	default:
		return ""
	}
}

// agentsHere returns the agents whose settings folder is on this computer.
func (a *app) agentsHere() ([]foundAgent, error) {
	in, err := a.installContext(true)
	if err != nil {
		return nil, err
	}
	var found []foundAgent
	for _, driver := range agents.Drivers {
		if !driver.Present(in) {
			continue
		}
		state, err := a.connectionOf(driver)
		found = append(found, foundAgent{driver: driver, state: state, err: err})
	}
	return found, nil
}

// waitingOf returns the agents that are left to connect, and why any of the others can't be.
func waitingOf(found []foundAgent) ([]agents.Driver, error) {
	var waiting []agents.Driver
	var failed error
	for _, agent := range found {
		switch {
		case agent.err != nil:
			failed = errors.Join(failed, agent.err)
		case agent.state != connected:
			waiting = append(waiting, agent.driver)
		}
	}
	return waiting, failed
}

type installer struct {
	a   *app
	ask asker
}

func installCmd(ctx context.Context, a *app) *cobra.Command {
	var dryRun bool
	cmd := a.configured(&cobra.Command{
		Use:   "install [agent|all]",
		Short: "Connect your agents: " + agentNames,
		Long: "Connect fusen to your coding agents.\n\n" +
			"Without a name it finds the agents on this computer and asks before it connects them.\n" +
			"With a name, or all for every agent it finds, it asks nothing.",
		Args: atMost(1),
		RunE: func(_ *cobra.Command, args []string) error {
			i := &installer{a: a, ask: newAsker(a.env)}
			return i.run(ctx, args, dryRun)
		},
	})
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "show what would change")
	return cmd
}

// run connects the agent that args names. For "all" it connects every agent found on this computer, and with no name
// those of them the person agrees to.
func (i *installer) run(ctx context.Context, args []string, dryRun bool) error {
	if strings.Contains(i.a.env.Executable, "go-build") {
		return errGoRun
	}
	if len(args) == 1 && args[0] != targetAll {
		driver, ok := agents.Named(args[0])
		if !ok {
			return fmt.Errorf("%w: fusen doesn't know an agent called %q", errUsage, args[0])
		}
		return i.connect(driver, dryRun)
	}
	found, err := i.a.agentsHere()
	if err != nil {
		return err
	}
	i.report(found)
	waiting, failed := waitingOf(found)
	if len(waiting) == 0 {
		return failed
	}
	if len(args) == 0 && !dryRun {
		agreed, err := i.agrees(ctx, waiting)
		if err != nil || !agreed {
			return errors.Join(failed, err)
		}
	}
	for _, driver := range waiting {
		failed = errors.Join(failed, i.connect(driver, dryRun))
	}
	return failed
}

func (i *installer) report(found []foundAgent) {
	if len(found) == 0 {
		i.a.printf("No agent found. After you install one: fusen install <%s>\n", agentNames)
		return
	}
	labels := make([]string, len(found))
	for n, agent := range found {
		labels[n] = agent.driver.Label + agent.note()
	}
	i.a.printf("Found: %s.\n", strings.Join(labels, ", "))
}

// agrees asks the person whether to connect the agents. With no terminal to ask in, the answer is no.
func (i *installer) agrees(ctx context.Context, waiting []agents.Driver) (bool, error) {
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
