package cli

// Codex's listener. Codex's turns run in its app-server daemon, which fusen can see and wake from
// outside, so one background process follows the session, reports its turns, and wakes it.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/handoff"
)

// errRelayed ends the session's watch once the listener has nothing left to wait for.
var errRelayed = errors.New("the listener is done")

// startBackgroundListener leaves the listener running past this hook: Codex's own hooks are short.
func startBackgroundListener(a *app, query handoff.Query) error {
	_, err := a.wakerFor(query)
	if err != nil {
		return err
	}
	return a.detachHook("background-listen", query)
}

// wakerFor returns the waker of the query's agent, or a usage error if fusen can't wake it.
func (a *app) wakerFor(query handoff.Query) (agents.Waker, error) {
	waker, ok, err := a.waker(query.Agent)
	if err != nil {
		return nil, err
	}
	if !ok || query.Session == "" {
		return nil, fmt.Errorf("%w: fusen can't wake %q sessions", errUsage, query.Agent)
	}
	return waker, nil
}

// hookBackgroundListen is the listener of an agent fusen wakes from outside. It follows the session
// through the daemon and tells fusen when its turns start and end, since Codex runs no hook when a
// turn is cut short or fails. It waits for comments only once the first state is reported, so fusen
// knows of a running turn before the listener can be handed anything.
func hookBackgroundListen(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error {
	waker, err := a.wakerFor(query)
	if err != nil {
		return err
	}
	if !reaches(ctx, waker, query.Session) {
		return nil // fusen can neither follow nor wake it, so nobody listens, and the page says so
	}
	listening, end := context.WithCancelCause(ctx)
	defer end(nil)
	reported := make(chan struct{})
	followed := make(chan struct{})
	go func() {
		defer close(followed)
		end(followSession(listening, a, waker, query, reported))
	}()
	relayErr := relayAfter(listening, reported, a, waker, query, cmp.Or(timeout, a.cfg.ListenWait, defaultListenWait))
	end(errRelayed)
	<-followed
	cause := context.Cause(listening)
	switch {
	case ctx.Err() != nil || errors.Is(cause, errRelayed):
		return relayErr
	case errors.Is(cause, agents.ErrSessionClosed):
		return nil // the agent quit, so nobody is left to relay to
	default:
		return fmt.Errorf("follow the session: %w", cause)
	}
}

// relayAfter waits for comments once the first state is reported, or returns when the listener ends.
func relayAfter(ctx context.Context, reported <-chan struct{}, a *app, waker agents.Waker, query handoff.Query, wait time.Duration) error {
	select {
	case <-reported:
	case <-ctx.Done():
		return nil
	}
	return relayComments(ctx, a, waker, query, wait)
}

// followSession reports the session's turns to fusen until the session closes, and closes reported
// once it has handled the first state. It returns agents.ErrSessionClosed when the session closed.
func followSession(ctx context.Context, a *app, waker agents.Waker, query handoff.Query, reported chan<- struct{}) error {
	var reportErr error
	wasRunning, isFirst := false, true
	err := waker.Watch(ctx, query.Session, func(state agents.SessionState) bool {
		running := state == agents.SessionRunning
		if running != wasRunning {
			reportErr = a.reportTurn(ctx, turnEvent(running), query)
		}
		wasRunning = running
		if isFirst {
			isFirst = false
			close(reported)
		}
		return reportErr == nil
	})
	switch {
	case reportErr != nil:
		return reportErr
	case err == nil:
		return agents.ErrSessionClosed
	default:
		return fmt.Errorf("watch the session: %w", err)
	}
}

func turnEvent(running bool) string {
	if running {
		return "turn-started"
	}
	return "turn-ended"
}

// relayComments waits for comments and wakes the session with them. A session busy by then is in a
// turn the watch reports a moment later: the comments go back to waiting, and the next round holds
// them until the turn ends, so the loop does not spin (Wake itself waits out a busy grace first).
func relayComments(ctx context.Context, a *app, waker agents.Waker, query handoff.Query, wait time.Duration) error {
	for {
		result, err := waitForComments(ctx, a.client, query, wait)
		if err != nil || result.Status != handoff.StatusComments {
			return err
		}
		err = waker.Wake(ctx, query.Session, result.Text)
		settleErr := settle(ctx, a.client, result, err == nil)
		switch {
		case errors.Is(err, agents.ErrSessionBusy):
			if settleErr != nil {
				return settleErr
			}
		case errors.Is(err, agents.ErrSessionClosed):
			return settleErr
		default:
			return errors.Join(err, settleErr)
		}
	}
}

// detachHook runs `fusen hook <event>` for the session in the background, outliving this hook.
func (a *app) detachHook(event string, query handoff.Query) error {
	return a.env.Detach(a.env.Cwd, a.cfg.LogFile(), "hook", event, "--agent", query.Agent, "--session", query.Session, "--owner", strconv.Itoa(query.Owner))
}

// reaches asks whether fusen can start turns in the session from outside. Any error means it can't
// right now, and the caller then lets nobody listen, so the reason is not needed.
func reaches(ctx context.Context, waker agents.Waker, session string) bool {
	ctx, cancel := context.WithTimeout(ctx, reachTimeout)
	defer cancel()
	return waker.Reaches(ctx, session) == nil
}

func (a *app) waker(agent string) (waker agents.Waker, ok bool, err error) {
	driver, known := agents.Named(agent)
	if !known {
		return nil, false, nil
	}
	in, err := a.installContext(false)
	if err != nil {
		return nil, false, err
	}
	waker = driver.Waker(in)
	return waker, waker != nil, nil
}
