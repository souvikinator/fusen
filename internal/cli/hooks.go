package cli

import (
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
	"github.com/souvikinator/fusen/internal/proc"
)

const (
	defaultListenWait = agents.ListenTimeout - time.Hour
	maxRound          = 240 * time.Second
	firstRetry        = time.Second
	maxRetry          = 15 * time.Second
	wakeExitCode      = 2
	maxHookInput      = 1 << 20
	reachTimeout      = 3 * time.Second
)

type hookInput struct {
	SessionID string `json:"session_id"`
	// PromptID names the turn. Only Claude Code gives one.
	PromptID string `json:"prompt_id"`
}

type hookFlags struct {
	agent   string
	session string
	timeout time.Duration
	owner   int
}

type hookEvent struct {
	name   string
	short  string
	hidden bool
	// startsFusen says the event also runs while fusen is off, and starts it. Any other event has nothing to tell a
	// fusen that is off.
	startsFusen bool
	run         func(ctx context.Context, a *app, query handoff.Query, timeout time.Duration) error
}

var hookEvents = []hookEvent{
	{name: "listen", short: "Mark the turn started, then wait for comments and hand them over the way the agent takes them", startsFusen: true, run: hookListen},
	{name: "resumed", short: "Listen again for a session that was opened again, marking no turn", run: hookResumed},
	{name: "turn-ended", short: "Tell fusen the agent's turn ended", run: hookTurnEnded},
	{name: "session-ended", short: "Tell fusen the agent left the session for another one", run: hookSessionEnded},
	{name: "pending-comments", short: "Attach the comments already waiting to the prompt that starts a turn", run: hookPendingComments},
	{name: "background-listen", short: "Codex's listener: follow the session through its daemon, and wake it with comments", hidden: true, startsFusen: true, run: hookBackgroundListen},
	{name: startFusenEvent, short: "Start fusen when it is off, then return", hidden: true, startsFusen: true, run: hookStartFusen},
}

const startFusenEvent = "start-fusen"

func hookCmd(ctx context.Context, a *app) *cobra.Command {
	var flags hookFlags
	cmd := &cobra.Command{
		Use:         "hook",
		Short:       "Agent hook entry points (hook JSON on stdin)",
		Long:        "Agent hook entry points (hook JSON on stdin). A failing hook never fails the agent, except `listen` and `turn-ended` for an agent with a plugin, which exit non-zero when fusen refuses them.\n\n`listen` runs when a turn starts. It starts fusen if it is off, marks the turn started, then waits for comments and hands them to the agent. One listener per turn; the newest replaces the older. Nobody listens for a run nobody attends.\n\n`resumed` runs when a session is opened again. It listens like `listen`, but marks no turn, as none runs.\n\n`turn-ended` runs when a turn ends, cleanly or not. It tells fusen the turn is over, so the listener can hand over waiting comments, or leave when the session owns no page. In the Codex app, whose turns fusen can't follow, it also starts the listener.\n\n`session-ended` runs when the agent leaves a session for another one, such as with `/clear`. Its listener leaves, and the session's pages say the agent isn't connected.\n\n`pending-comments` runs when a typed prompt starts a turn, and attaches the comments already waiting to it.\n\nFUSEN_LISTEN_WAIT is the seconds a listener waits to wake an agent with comments.",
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
			Use:    event.name,
			Short:  event.short,
			Hidden: event.hidden,
			Args:   exactly(0),
			RunE:   func(_ *cobra.Command, _ []string) error { return runHook(ctx, a, flags, event) },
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
	if !event.startsFusen && !a.client.Alive(ctx) {
		return nil
	}
	if flags.owner == 0 && proc.IsAdopter(a.env.Parent) {
		return nil // the agent died before this hook started, so nobody is left to listen for
	}
	query := handoff.Query{
		Session: cmp.Or(flags.session, input.SessionID),
		Agent:   flags.agent,
		Owner:   cmp.Or(flags.owner, a.env.Parent),
		Turn:    input.PromptID,
	}
	queue, err := a.queue(query)
	if err != nil {
		return err
	}
	query.Queued = queue != nil
	ownerCtx, stop := proc.WhileAlive(ctx, query.Owner)
	defer stop()
	err = event.run(ownerCtx, a, query, flags.timeout)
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

// hookPendingComments attaches the comments already waiting to the prompt that starts a turn.
func hookPendingComments(ctx context.Context, a *app, query handoff.Query, _ time.Duration) error {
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

// hookTurnEnded tells fusen the agent's turn is over, however it ended.
func hookTurnEnded(ctx context.Context, a *app, query handoff.Query, _ time.Duration) error {
	err := a.report(ctx, "turn-ended", query)
	if err != nil && deliveryOf(query.Agent) == agents.DeliverByPlugin {
		return failClosed(err) // the plugin tells the user why fusen refused
	}
	if err != nil || !query.Queued {
		return err
	}
	// Nothing follows a queued session, and the listener that started with this turn left if no page was open yet.
	return startBackgroundListener(a, query)
}

// hookSessionEnded runs when the agent process goes on with another session: this one can hear nothing any more.
func hookSessionEnded(ctx context.Context, a *app, query handoff.Query, _ time.Duration) error {
	return a.report(ctx, "session-ended", query)
}

// startFusen starts fusen when it is off, so the listener of this turn already waits when the agent opens its first
// page. It does so from a process that ends at once. As the child of a listener, which waits for hours, a fusen that
// stopped would keep its pid, so `fusen stop` would wait for it in vain, and an agent that ends its hooks together with
// their children would end fusen too.
func (a *app) startFusen(ctx context.Context) error {
	if a.client.Alive(ctx) {
		return nil
	}
	return a.env.RunSelf(ctx, "hook", startFusenEvent)
}

func hookStartFusen(ctx context.Context, a *app, _ handoff.Query, _ time.Duration) error {
	return failClosed(a.client.StartIfOff(ctx, a.env.Executable))
}

// report tells fusen what happened to the agent process: its turn started ("turn-started") or ended ("turn-ended"), or
// it left the session ("session-ended").
func (a *app) report(ctx context.Context, event string, query handoff.Query) error {
	err := a.client.Do(ctx, http.MethodPost, "/api/"+event+"?"+queryString(query), struct{}{}, nil)
	if err != nil {
		return fmt.Errorf("report %s: %w", event, err)
	}
	return nil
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
		"agent":   query.Agent,
		"owner":   strconv.Itoa(query.Owner),
		"turn":    query.Turn,
		"queued":  strconv.FormatBool(query.Queued),
	}
}

func waitForComments(ctx context.Context, c *client.Client, query handoff.Query, wait time.Duration) (handoff.Result, error) {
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
