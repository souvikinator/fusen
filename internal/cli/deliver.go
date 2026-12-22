package cli

// How `fusen hook listen` hands comments to each kind of agent (see agents.Delivery).

import (
	"bufio"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/handoff"
)

func deliveryOf(name string) agents.Delivery {
	driver, _ := agents.Named(name)
	return driver.Delivery
}

// hookListen runs when a turn starts: the agent's listener starts fusen if it is off, marks the turn started, then waits
// for comments and hands them over. Nobody listens for a run nobody attends: its agent waits for the hook
// to exit before it does. The listener marks the turn itself, once, and fusen does not on attach,
// because the listener reconnects in rounds and a later round must not start a turn again.
func hookListen(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error {
	driver, _ := agents.Named(query.Agent)
	if driver.Unattended(a.env.Getenv) {
		return nil
	}
	listenWait := a.listenWait(timeout)
	switch driver.Delivery {
	case agents.DeliverByExitCode:
		return hookWake(ctx, a, query, listenWait)
	case agents.DeliverByPlugin:
		return hookPlugin(ctx, a, query, listenWait)
	default:
		return startBackgroundListener(a, query)
	}
}

// hookResumed runs when a session is opened again: the listener died with the old agent process, and no turn runs until
// somebody types. So it marks none, or waiting comments would wait for the end of a turn that never started. Only an
// agent woken by exit code runs it.
func hookResumed(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error {
	driver, _ := agents.Named(query.Agent)
	if driver.Unattended(a.env.Getenv) {
		return nil
	}
	return wakeByExitCode(ctx, a, query, a.listenWait(timeout))
}

// listenWait is how long a listener waits for comments.
func (a *app) listenWait(flag time.Duration) time.Duration {
	return cmp.Or(flag, a.cfg.ListenWait, defaultListenWait)
}

// hookWake marks the turn started, then waits for comments and wakes the agent with them.
func hookWake(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	err := a.startFusen(ctx)
	if err != nil {
		return err
	}
	err = a.report(ctx, "turn-started", query)
	if err != nil {
		return err
	}
	return wakeByExitCode(ctx, a, query, wait)
}

// wakeByExitCode waits for comments and wakes the agent with them: they go to stderr, and the
// exit code tells the agent to start a turn.
func wakeByExitCode(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	result, err := waitForComments(ctx, a.client, query, wait)
	if err != nil || result.Status != handoff.StatusComments {
		return err
	}
	_, err = io.WriteString(a.env.Stderr, result.Text)
	settleErr := settle(ctx, a.client, result, err == nil)
	if err != nil {
		return errors.Join(fmt.Errorf("pass the comments on: %w", err), settleErr)
	}
	if settleErr != nil {
		_, _ = fmt.Fprintf(a.env.Stderr, "fusen: %v\n", settleErr)
	}
	return &exitError{code: wakeExitCode}
}

// hookPlugin marks the turn started, then says so with one line, so the plugin can end the turn
// strictly after the mark, and then waits for comments.
func hookPlugin(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	err := a.startFusen(ctx)
	if err != nil {
		return err // not failClosed: a fusen that can't start must not bother the user with every message
	}
	err = a.report(ctx, "turn-started", query)
	if err != nil {
		return failClosed(err)
	}
	err = writeJSONLine(a, map[string]bool{"listening": true})
	if err != nil {
		return failClosed(err)
	}
	result, err := waitForComments(ctx, a.client, query, wait)
	if err != nil || result.Status != handoff.StatusComments {
		return failClosed(err)
	}
	err = writeJSONLine(a, map[string]string{"text": result.Text})
	if err != nil {
		return failClosed(errors.Join(err, settle(ctx, a.client, result, false)))
	}
	return failClosed(settle(ctx, a.client, result, pluginAnswered(a.env.Stdin)))
}

func pluginAnswered(stdin io.Reader) bool {
	if stdin == nil {
		return false
	}
	reply, err := bufio.NewReader(stdin).ReadString('\n')
	return err == nil && reply == "ok\n"
}
