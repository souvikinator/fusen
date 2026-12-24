package sessions

// ask is one ask an agent got, followed until a turn answered it or left it. Each goes, in memory, through the turn
// that takes it:
//
//	handed over ─► received: the process's next turn starts (or is running when a prompt takes the ask)
//	               ─► over: that turn ends, or the process goes away
//
// An ask that is over and confirmed delivered, with no answer in its thread, is unanswered.
//
// A turn that ends before the receiving one starts belongs to an earlier prompt, so it says nothing about the ask.
// A hand-over only goes out between turns, so the receiving turn is the next one the process starts. What a restart of
// fusen forgets is never guessed at: such an ask stays delivered.
type ask struct {
	handoff     string
	owner       int
	isReceived  bool
	isConfirmed bool
	isOver      bool
}

func (a *ask) receive() { a.isReceived = true }

func (a *ask) endTurn() { a.isOver = a.isOver || a.isReceived }

// A Handover is asks given to an agent process at once.
type Handover struct {
	ID   string
	Asks []string
	// JoinsTurn says a prompt took them: they belong to the turn p is in, if it is in one, not to the next.
	JoinsTurn bool
}

// Handed follows the asks of a hand-over to p, replacing what was known of them from an earlier one.
func (t *Tracker) Handed(p Process, over Handover) {
	t.mu.Lock()
	defer t.mu.Unlock()
	s := t.sessionOf(p)
	for _, id := range over.Asks {
		t.dropAsk(id)
		s.asks[id] = &ask{handoff: over.ID, owner: p.Owner, isReceived: over.JoinsTurn && s.turns[p.Owner] != nil}
	}
}

func (t *Tracker) dropAsk(id string) {
	for _, s := range t.sessions {
		delete(s.asks, id)
	}
}

// Confirmed records that the agent has the asks of a hand-over.
func (t *Tracker) Confirmed(handoffID string) error {
	var left []string
	t.mu.Lock()
	for _, s := range t.sessions {
		for _, each := range s.asks {
			each.isConfirmed = each.isConfirmed || each.handoff == handoffID
		}
		left = append(left, s.takeUnanswered()...)
	}
	t.mu.Unlock()
	return t.mark(left)
}

// Released forgets the asks of a hand-over that failed: they go out again.
func (t *Tracker) Released(handoffID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, s := range t.sessions {
		for id, each := range s.asks {
			if each.handoff == handoffID {
				delete(s.asks, id)
			}
		}
	}
}

// asksOf does something to every ask handed to one of the session's agent processes.
func (s *session) asksOf(owner int, do func(*ask)) {
	for _, each := range s.asks {
		if each.owner == owner {
			do(each)
		}
	}
}

// dropOwner is the end of every ask handed to a process that went away: it ran the turns, so none goes on without it.
// Those it never confirmed go out again.
func (s *session) dropOwner(owner int) {
	for id, each := range s.asks {
		if each.owner != owner {
			continue
		}
		each.isOver = true
		if !each.isConfirmed {
			delete(s.asks, id)
		}
	}
}

// giveUpOn is the end of every ask handed to a process that hasn't been heard of since its turn started.
func (s *session) giveUpOn(owner int) {
	s.asksOf(owner, func(each *ask) { each.isOver = true })
}

// takeUnanswered returns the asks that are over and confirmed, and stops following them.
func (s *session) takeUnanswered() []string {
	var left []string
	for id, each := range s.asks {
		if each.isOver && each.isConfirmed {
			left = append(left, id)
			delete(s.asks, id)
		}
	}
	return left
}
