// Package signal wakes every waiter at once without dropping a wake-up.
package signal

import "sync"

// Broadcast is a change signal; call Wait before reading the state so no change slips through.
type Broadcast struct {
	mu sync.Mutex
	ch chan struct{}
}

// New returns a Broadcast nobody has been notified on yet.
func New() *Broadcast { return &Broadcast{ch: make(chan struct{})} }

// Wait returns a channel that closes on the next Notify.
func (b *Broadcast) Wait() <-chan struct{} {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.ch
}

// Notify wakes everyone holding a channel from Wait.
func (b *Broadcast) Notify() {
	b.mu.Lock()
	defer b.mu.Unlock()
	close(b.ch)
	b.ch = make(chan struct{})
}
