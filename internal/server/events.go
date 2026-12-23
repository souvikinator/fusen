package server

import (
	"cmp"
	"context"
	"encoding/binary"
	"net/http"
	"slices"
	"sync"
	"time"

	"golang.org/x/net/websocket"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
)

const (
	eventThreads = "threads"
	eventReload  = "reload"
	eventPeople  = "people"
	// eventSharing tells the owner's tabs that a place a page is shared to works differently now, so Share looks again.
	eventSharing = "sharing"
)

const (
	socketSilentFor  = 3 * time.Minute
	socketRefused    = 4000
	maxSocketMessage = 64
)

type hub struct {
	version string

	mu     sync.Mutex
	subs   map[string]map[*subscriber]struct{}
	joined int64
}

type subscriber struct {
	who    people.Person
	guest  string
	joined int64

	mu      sync.Mutex
	pending []string
	wake    chan struct{}
}

func newHub(version string) *hub {
	return &hub{version: version, subs: map[string]map[*subscriber]struct{}{}}
}

func (h *hub) publish(topic, event string) { h.publishExcept(topic, event, nil) }

func (h *hub) publishExcept(topic, event string, except *subscriber) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for sub := range h.subs[topic] {
		if sub != except {
			sub.add(event)
		}
	}
}

func (h *hub) viewers(topic string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.subs[topic])
}

func (h *hub) present(topics ...string) []people.Person {
	h.mu.Lock()
	var subs []*subscriber
	for _, topic := range topics {
		for sub := range h.subs[topic] {
			subs = append(subs, sub)
		}
	}
	h.mu.Unlock()
	slices.SortFunc(subs, func(a, b *subscriber) int { return cmp.Compare(a.joined, b.joined) })
	list := make([]people.Person, len(subs))
	for i, sub := range subs {
		list[i] = sub.who
	}
	return people.Seen("", list)
}

type door struct {
	guest  string
	limits config.Limits
}

type seat struct {
	topic string
	who   people.Person
	door  *door
}

var (
	errPageBusy    = errorf(http.StatusTooManyRequests, "This page is busy; refresh to see new comments")
	errTooManyTabs = errorf(http.StatusTooManyRequests, "Too many tabs open on this page. Close one and try again.")
)

// Must match mayJoin in web/worker/rules.js; shared cases live in test/rules/guest-tabs.json.
func mayJoin(open []string, guest string, limits config.Limits) error {
	if len(open) >= limits.TabsPerPage {
		return errPageBusy
	}
	own := 0
	for _, other := range open {
		if other == guest {
			own++
		}
	}
	if own >= limits.TabsPerGuest {
		return errTooManyTabs
	}
	return nil
}

func (h *hub) mayEnter(topic string, door *door) error {
	if door == nil {
		return nil
	}
	open := make([]string, 0, len(h.subs[topic]))
	for sub := range h.subs[topic] {
		open = append(open, sub.guest)
	}
	return mayJoin(open, door.guest, door.limits)
}

func (h *hub) subscribe(at seat) (sub *subscriber, unsubscribe func(), err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	err = h.mayEnter(at.topic, at.door)
	if err != nil {
		return nil, nil, err
	}
	h.joined++
	sub = &subscriber{who: at.who, joined: h.joined, wake: make(chan struct{}, 1)}
	if at.door != nil {
		sub.guest = at.door.guest
	}
	if h.subs[at.topic] == nil {
		h.subs[at.topic] = map[*subscriber]struct{}{}
	}
	h.subs[at.topic][sub] = struct{}{}
	return sub, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.subs[at.topic], sub)
		if len(h.subs[at.topic]) == 0 {
			delete(h.subs, at.topic)
		}
	}, nil
}

func (s *subscriber) add(event string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if slices.Contains(s.pending, event) {
		return
	}
	s.pending = append(s.pending, event)
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *subscriber) take() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	events := s.pending
	s.pending = nil
	return events
}

type message struct {
	Event   string `json:"event,omitempty"`
	Version string `json:"version,omitempty"`
}

func (h *hub) stream(w http.ResponseWriter, r *http.Request, at seat, onChange func(*subscriber)) {
	ctx, gone := context.WithCancel(r.Context())
	defer gone()
	serve := func(conn *websocket.Conn) {
		sub, unsubscribe, err := h.subscribe(at)
		if err != nil {
			refuseSocket(conn, err)
			return
		}
		defer onChange(sub)
		defer unsubscribe()
		onChange(sub)
		conn.MaxPayloadBytes = maxSocketMessage
		err = websocket.JSON.Send(conn, message{Version: h.version, Event: eventThreads})
		if err != nil {
			return
		}
		go answerPings(conn, gone)
		pump(ctx, conn, sub)
	}
	// Browsers skip CORS for sockets, so the route must have applied the Origin check.
	websocket.Server{Handler: serve}.ServeHTTP(w, r)
}

func refuseSocket(conn *websocket.Conn, refused error) {
	frame, err := conn.NewFrameWriter(websocket.CloseFrame)
	if err != nil {
		return
	}
	// Only a close frame tells the tab why, so it stops retrying; one that already hung up needs no telling.
	_, _ = frame.Write(append(closeCode(refused), refused.Error()...))
}

func closeCode(refused error) []byte {
	status := statusOf(refused)
	if status < 0 || status > 999 {
		status = http.StatusInternalServerError
	}
	return binary.BigEndian.AppendUint16(nil, socketRefused+uint16(status))
}

func answerPings(conn *websocket.Conn, gone context.CancelFunc) {
	defer gone()
	for {
		err := conn.SetReadDeadline(time.Now().Add(socketSilentFor))
		if err != nil {
			return
		}
		var text string
		err = websocket.Message.Receive(conn, &text)
		if err != nil {
			return
		}
		if text != "ping" {
			continue
		}
		err = websocket.Message.Send(conn, "pong")
		if err != nil {
			return
		}
	}
}

func pump(ctx context.Context, conn *websocket.Conn, sub *subscriber) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-sub.wake:
			for _, event := range sub.take() {
				err := websocket.JSON.Send(conn, message{Event: event})
				if err != nil {
					return
				}
			}
		}
	}
}
