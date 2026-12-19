// Package agents holds everything fusen knows about each coding agent.
package agents

import "slices"

// Delivery is how an agent takes comments when a turn ends.
type Delivery int

const (
	// DeliverByWaker relays comments into the session from outside: a background listener starts a turn in it.
	DeliverByWaker Delivery = iota
	// DeliverByExitCode wakes the agent by exiting with code 2, comments on stderr.
	DeliverByExitCode
	// DeliverByPlugin hands comments to the agent's own plugin as one JSON line.
	DeliverByPlugin
)

// Driver is one coding agent.
type Driver struct {
	Name             string
	Label            string
	SessionVariables []string
	Delivery         Delivery
	WakeVia          string
	// UnattendedWhen says, from a hook's environment, that nobody attends the session (a headless
	// run); nil when the agent gives no such sign.
	UnattendedWhen func(getenv func(string) string) bool
	configDir      func(in *InstallContext) string
	install        func(in *InstallContext, dir string) (note string, err error)
	waker          func(in *InstallContext) Waker
}

// Drivers are the agents fusen supports.
var Drivers = []Driver{claude, codex, opencode, pi, omp}

// Named returns the driver called name.
func Named(name string) (Driver, bool) {
	i := slices.IndexFunc(Drivers, func(d Driver) bool { return d.Name == name })
	if i < 0 {
		return Driver{}, false
	}
	return Drivers[i], true
}

// Label returns the display name of the agent called name, or "" if fusen doesn't know it.
func Label(name string) string {
	driver, ok := Named(name)
	if !ok {
		return ""
	}
	return driver.Label
}

// FromEnvironment returns the session id and agent name of the agent that ran this command.
func FromEnvironment(getenv func(string) string) (session, agent string) {
	session = getenv("FUSEN_SESSION")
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
