// Package agents holds everything fusen knows about each coding agent.
package agents

import (
	"cmp"
	"context"
	"slices"
)

// Delivery is how an agent's listener hands it comments.
type Delivery int

const (
	// DeliverByWaker relays comments into the session from outside: a background listener starts a turn in it.
	DeliverByWaker Delivery = iota
	// DeliverByExitCode wakes the agent by exiting with code 2, comments on stderr.
	DeliverByExitCode
	// DeliverByPlugin hands comments to the agent's own plugin as one JSON line.
	DeliverByPlugin
)

// Queue takes text for a session fusen can't watch. The agent keeps it until the session is idle and then starts a
// turn with it, so handing text over starts no turn by itself, and fusen hears of none of the session's turns.
type Queue interface {
	Add(ctx context.Context, session, text string) error
}

// Health is one thing fusen doctor says about an agent besides whether it is installed.
type Health struct {
	OK     bool
	What   string
	Advice string
}

// Driver is one coding agent.
type Driver struct {
	Name  string
	Label string
	// SessionVariables are variables only this agent sets, so they name the session and the agent.
	SessionVariables []string
	Delivery         Delivery
	WakeVia          string
	// UnattendedWhen says, from a hook's environment, that nobody attends the session (a headless
	// run); nil when the agent gives no such sign.
	UnattendedWhen func(getenv func(string) string) bool
	configDir      func(in *InstallContext) string
	install        func(in *InstallContext, dir string) (note string, err error)
	waker          func(in *InstallContext) Waker
	// queue is set for an agent with sessions fusen can only reach through the agent's own queue; see Queue.
	queue  func(in *InstallContext, owner int) Queue
	health func(ctx context.Context, in *InstallContext) []Health
}

// Drivers are the agents fusen supports.
var Drivers = []Driver{claude, codex, opencode, pi, omp, hermes}

// Named returns the driver called name.
func Named(name string) (Driver, bool) {
	i := slices.IndexFunc(Drivers, func(d Driver) bool { return d.Name == name })
	if i < 0 {
		return Driver{}, false
	}
	return Drivers[i], true
}

// Names returns what `fusen install` calls each agent.
func Names() []string {
	names := make([]string, len(Drivers))
	for i, driver := range Drivers {
		names[i] = driver.Name
	}
	return names
}

// Label returns the display name of the agent called name, or "" if fusen doesn't know it.
func Label(name string) string {
	driver, ok := Named(name)
	if !ok {
		return ""
	}
	return driver.Label
}

// sharedSessionVariables name a session but not its agent, the first that is set winning: FUSEN_SESSION is set by
// a person or by fusen's plugin in OpenCode 1, PI_SESSION_ID by Pi and oh-my-pi alike.
var sharedSessionVariables = []string{"FUSEN_SESSION", "PI_SESSION_ID"}

// sessionVariablesNotOf returns every variable FromEnvironment reads that is not d's own. In a command that d's agent
// runs, they are left over from wherever the agent was started.
func sessionVariablesNotOf(d Driver) []string {
	variables := slices.Clone(sharedSessionVariables)
	for _, other := range Drivers {
		if other.Name != d.Name {
			variables = append(variables, other.SessionVariables...)
		}
	}
	return variables
}

// FromEnvironment returns the session id and agent name of the agent that ran this command.
func FromEnvironment(getenv func(string) string) (session, agent string) {
	for _, name := range sharedSessionVariables {
		session = cmp.Or(session, getenv(name))
	}
	for _, driver := range Drivers {
		for _, name := range driver.SessionVariables {
			value := getenv(name)
			if value != "" {
				if session == "" {
					session = value
				}
				return session, driver.Name
			}
		}
	}
	return session, ""
}

// Unattended reports whether the hook's environment says nobody attends the agent's session.
func (d Driver) Unattended(getenv func(string) string) bool {
	return d.UnattendedWhen != nil && d.UnattendedWhen(getenv)
}

// Waker returns what starts turns in the agent's sessions from outside, or nil if nothing can.
func (d Driver) Waker(in *InstallContext) Waker {
	if d.waker == nil {
		return nil
	}
	return d.waker(in)
}

// Queue returns the queue of a session fusen can't watch, or nil for one it follows: in has the environment of the
// session's hooks, and owner is the agent process that runs them.
func (d Driver) Queue(in *InstallContext, owner int) Queue {
	if d.queue == nil {
		return nil
	}
	return d.queue(in, owner)
}

// Health reports what fusen doctor should say about the driver's agent, once it is installed.
func (d Driver) Health(ctx context.Context, in *InstallContext) []Health {
	if d.health == nil {
		return nil
	}
	return d.health(ctx, in)
}
