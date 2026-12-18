package cli

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/pause"
	"github.com/souvikinator/fusen/internal/presence"
	"github.com/souvikinator/fusen/internal/proc"
)

const (
	defaultListenWait = agents.ListenTimeout - time.Hour
	defaultHoldWait   = agents.HoldTimeout - 5*time.Minute
	maxRound          = 240 * time.Second
	firstRetry        = time.Second
	maxRetry          = 15 * time.Second
	wakeExitCode      = 2
	maxHookInput      = 1 << 20
	reachTimeout      = 3 * time.Second
)

type hookInput struct {
	SessionID string `json:"session_id"`
	Cwd       string `json:"cwd"`
}

type hookFlags struct {
	agent   string
	session string
	timeout time.Duration
	owner   int
}

type hookEvent struct {
	name  string
	short string
	run   func(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error
}

var hookEvents = []hookEvent{
	{"stop", "End the agent's turn, handing it comments the way the agent takes them", hookStop},
	{"relay", "Wait for comments, then start a turn with them in the agent's session", hookRelay},
	{"prompt", "Add waiting comments to the user's next prompt", hookPrompt},
	{"interrupt", "Tell fusen the agent's turn ended without anyone listening", hookInterrupt},
}

func hookCmd(ctx context.Context, a *app) *cobra.Command {
	var flags hookFlags
	cmd := &cobra.Command{
		Use:         "hook",
		Short:       "Agent hook entry points (hook JSON on stdin)",
		Long:        "Agent hook entry points (hook JSON on stdin). A failing hook never fails the agent, except `stop` for an agent with a plugin, which exits non-zero when fusen refuses it.\n\nFUSEN_LISTEN_WAIT is the seconds a stop hook waits to wake an agent with comments; FUSEN_HOOK_WAIT, the seconds one holds an agent's turn open.",
		Args:        exactly(0),
		RunE:        needSubcommand,
		Annotations: map[string]string{failOpenKey: "true"},
	}
	cmd.PersistentFlags().StringVar(&flags.agent, "agent", "", "agent name")
	cmd.PersistentFlags().StringVar(&flags.session, "session", "", "session id")
	cmd.PersistentFlags().DurationVar(&flags.timeout, "timeout", 0, "how long to wait, e.g. 30s (default per event)")
	cmd.PersistentFlags().IntVar(&flags.owner, "owner", 0, "agent process the hook belongs to (default: the process that started the hook)")
	for _, event := range hookEvents {
		cmd.AddCommand(&cobra.Command{
			Use:   event.name,
			Short: event.short,
			Args:  exactly(0),
			RunE:  func(_ *cobra.Command, _ []string) error { return runHook(ctx, a, flags, event) },
		})
	}
	return a.configured(cmd)
}

func runHook(ctx context.Context, a *app, flags hookFlags, event hookEvent) error {
	var input hookInput
	if deliveryOf(flags.agent) != agents.DeliverByPlugin {
		var err error
		input, err = readHookInput(a.env)
		if err != nil {
			return err
		}
	}
	if !a.client.Alive(ctx) {
		return nil
	}
	query := handoff.Query{
		Session: cmp.Or(flags.session, input.SessionID),
		Cwd:     cmp.Or(input.Cwd, a.env.Cwd),
		Agent:   flags.agent,
		Owner:   cmp.Or(flags.owner, a.env.Parent),
	}
	ownerCtx, stop := proc.WhileAlive(ctx, query.Owner)
	defer stop()
	err := event.run(ownerCtx, a, query, flags.timeout)
	// Nobody is left to tell when the owner went away mid-wait.
	ownerGone := errors.Is(err, context.Canceled) && ownerCtx.Err() != nil && ctx.Err() == nil
	if ownerGone {
		return nil
	}
	return err
}

func readHookInput(env Env) (hookInput, error) {
	var input hookInput
	if env.StdinIsTerminal || env.Stdin == nil {
		return input, nil
	}
	data, err := io.ReadAll(io.LimitReader(env.Stdin, maxHookInput))
	if err != nil {
		return input, fmt.Errorf("read hook input: %w", err)
	}
	if len(data) == 0 {
		return input, nil
	}
	err = json.Unmarshal(data, &input)
	if err != nil {
		return input, fmt.Errorf("parse hook input: %w", err)
	}
	return input, nil
}

func deliveryOf(name string) agents.Delivery {
	driver, _ := agents.Named(name)
	return driver.Delivery
}

func hookStop(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error {
	listenWait := cmp.Or(timeout, a.cfg.ListenWait, defaultListenWait)
	switch deliveryOf(query.Agent) {
	case agents.DeliverByExitCode:
		return hookWake(ctx, a, query, listenWait)
	case agents.DeliverByPlugin:
		return hookPlugin(ctx, a, query, listenWait)
	default:
		return hookWaker(ctx, a, query, cmp.Or(timeout, a.cfg.HookWait, defaultHoldWait))
	}
}

func hookWake(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	query.Mode = presence.ModeWake
	result, err := holdForComments(ctx, a.client, query, wait)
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

func hookPlugin(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	query.Mode = presence.ModeWake
	result, err := holdForComments(ctx, a.client, query, wait)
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

func hookWaker(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	waker, ok, err := a.waker(query.Agent)
	if err != nil {
		return err
	}
	canRelay := ok && query.Session != "" && reaches(ctx, waker, query.Session)
	if canRelay {
		return a.env.Detach(query.Cwd, a.cfg.LogFile(), "hook", "relay", "--agent", query.Agent, "--session", query.Session, "--owner", strconv.Itoa(query.Owner))
	}
	return hookHold(ctx, a, query, wait)
}

func reaches(ctx context.Context, waker agents.Waker, session string) bool {
	ctx, cancel := context.WithTimeout(ctx, reachTimeout)
	defer cancel()
	return waker.Reaches(ctx, session) == nil
}

func hookRelay(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error {
	waker, ok, err := a.waker(query.Agent)
	if err != nil {
		return err
	}
	if !ok || query.Session == "" {
		return fmt.Errorf("%w: fusen can't wake %q sessions", errUsage, query.Agent)
	}
	query.Mode = presence.ModeWake
	deadline := time.Now().Add(cmp.Or(timeout, a.cfg.ListenWait, defaultListenWait))
	for time.Now().Before(deadline) {
		result, err := holdForComments(ctx, a.client, query, min(maxRound, time.Until(deadline)))
		switch {
		case err != nil:
			return err
		case result.Status == handoff.StatusComments:
			err = waker.Wake(ctx, query.Session, result.Text)
			settleErr := settle(ctx, a.client, result, err == nil)
			if errors.Is(err, agents.ErrSessionBusy) || errors.Is(err, agents.ErrSessionClosed) {
				return settleErr
			}
			return errors.Join(err, settleErr)
		case result.Status != handoff.StatusTimeout:
			return nil
		}
		if errors.Is(waker.Reaches(ctx, query.Session), agents.ErrSessionClosed) {
			return nil
		}
	}
	return nil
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
	if waker == nil {
		return nil, false, nil
	}
	settings, err := a.cfg.LoadSettings()
	if err != nil {
		return nil, false, err
	}
	return waker, !settings.Holds(agent), nil
}

func hookHold(ctx context.Context, a *app, query handoff.Query, wait time.Duration) error {
	query.Mode = presence.ModeHold
	result, err := holdForComments(ctx, a.client, query, wait)
	if err != nil || result.Status != handoff.StatusComments {
		return err
	}
	err = writeJSONLine(a, map[string]string{"decision": "block", "reason": result.Text})
	return errors.Join(err, settle(ctx, a.client, result, err == nil))
}

func hookPrompt(ctx context.Context, a *app, query handoff.Query, _ time.Duration) error {
	var result handoff.Result
	err := a.client.Do(ctx, http.MethodGet, "/api/pending?"+queryString(query), nil, &result)
	if err != nil {
		return err
	}
	if result.Status != handoff.StatusComments {
		return nil
	}
	err = writeJSONLine(a, map[string]any{
		"hookSpecificOutput": map[string]string{"hookEventName": "UserPromptSubmit", "additionalContext": result.Text},
	})
	return errors.Join(err, settle(ctx, a.client, result, err == nil))
}

func hookInterrupt(ctx context.Context, a *app, query handoff.Query, _ time.Duration) error {
	return a.client.Do(ctx, http.MethodPost, "/api/turn-ended?"+queryString(query), struct{}{}, nil)
}

func settle(ctx context.Context, c *client.Client, result handoff.Result, delivered bool) error {
	if result.Handoff == "" {
		return nil
	}
	action := "release"
	if delivered {
		action = "confirm"
	}
	err := c.Do(ctx, http.MethodPost, "/api/handoffs/"+url.PathEscape(result.Handoff)+"/"+action, struct{}{}, nil)
	if err != nil {
		return fmt.Errorf("%s handoff: %w", action, err)
	}
	return nil
}

func writeJSONLine(a *app, value any) error {
	err := json.NewEncoder(a.env.Stdout).Encode(value)
	if err != nil {
		return fmt.Errorf("write hook output: %w", err)
	}
	return nil
}

func queryString(query handoff.Query) string { return client.Query(queryValues(query)) }

func queryValues(query handoff.Query) map[string]string {
	return map[string]string{
		"session": query.Session,
		"cwd":     query.Cwd,
		"agent":   query.Agent,
		"mode":    string(query.Mode),
		"owner":   strconv.Itoa(query.Owner),
	}
}

func holdForComments(ctx context.Context, c *client.Client, query handoff.Query, wait time.Duration) (handoff.Result, error) {
	deadline := time.Now().Add(wait)
	retry := firstRetry
	for {
		left := time.Until(deadline)
		if left <= 0 {
			return handoff.Result{Status: handoff.StatusTimeout}, nil
		}
		round := min(left, maxRound)
		var result handoff.Result
		values := queryValues(query)
		values["timeout"] = strconv.Itoa(max(1, int(round.Seconds())))
		err := c.Do(ctx, http.MethodGet, "/api/wait?"+client.Query(values), nil, &result)
		switch {
		case errors.Is(err, client.ErrUnreachable):
			if !pause.For(ctx, min(retry, time.Until(deadline))) {
				return handoff.Result{}, fmt.Errorf("stopped waiting: %w", ctx.Err())
			}
			retry = min(retry*2, maxRetry)
		case err != nil:
			return handoff.Result{}, err
		case result.Status == handoff.StatusTimeout:
			retry = firstRetry
		default:
			return result, nil
		}
	}
}
