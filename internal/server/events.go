package server

import (
	"cmp"
	"context"
	"encoding/binary"
	"errors"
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

// The code every tab's socket is closed with when fusen stops: for good, or to come back as another version. The page
// reads the second in live.js.
const (
	socketStopped  = 1001
	socketUpdating = 4503
)

type hub struct {
	version string

	// left is closed when fusen stops. goodbye, set before that, is the code the sockets are closed with.
	left    chan struct{}
	goodbye uint16
	streams sync.WaitGroup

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
	return &hub{version: version, left: make(chan struct{}), subs: map[string]map[*subscriber]struct{}{}}
}

// leave closes every socket with code, waiting at most within for them to be told, and lets no new one in. After it
// nothing is published: a page that hears of a change asks for it, and fusen is about to stop answering.
func (h *hub) leave(code uint16, within time.Duration) {
	h.mu.Lock()
	h.goodbye = code
	close(h.left)
	h.mu.Unlock()
	told := make(chan struct{})
	go func() {
		h.streams.Wait()
		close(told)
	}()
	select {
	case <-told:
	case <-time.After(within):
	}
}

func (h *hub) hasLeft() bool {
	select {
	case <-h.left:
		return true
	default:
		return false
	}
}

func (h *hub) publish(topic, event string) { h.publishExcept(topic, event, nil) }

func (h *hub) publishExcept(topic, event string, except *subscriber) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.hasLeft() {
		return
	}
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

var errLeft = errors.New("fusen is stopping")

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
	if h.hasLeft() {
		return nil, nil, errLeft
	}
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
	h.streams.Add(1)
	return sub, func() {
		defer h.streams.Done()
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
		if errors.Is(err, errLeft) {
			closeSocket(conn, h.goodbye, "")
			return
		}
		if err != nil {
			closeSocket(conn, closeCode(err), err.Error())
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
		h.pump(ctx, conn, sub)
	}
	// Browsers skip CORS for sockets, so the route must have applied the Origin check.
	websocket.Server{Handler: serve}.ServeHTTP(w, r)
}

type closing struct {
	code   uint16
	reason string
}

var errNotClosing = errors.New("not a closing")

// Sent through a codec, a close frame waits for a message being written, as every other message does.
var closeFrame = websocket.Codec{Marshal: func(v any) ([]byte, byte, error) {
	why, ok := v.(closing)
	if !ok {
		return nil, 0, errNotClosing
	}
	return append(binary.BigEndian.AppendUint16(nil, why.code), why.reason...), websocket.CloseFrame, nil
}}

// closeSocket tells the tab why it is closed, which only a close frame can: it then knows whether to try again. A tab
// that already hung up needs no telling.
func closeSocket(conn *websocket.Conn, code uint16, reason string) {
	_ = closeFrame.Send(conn, closing{code: code, reason: reason})
}

func closeCode(refused error) uint16 {
	status := statusOf(refused)
	if status < 0 || status > 999 {
		status = http.StatusInternalServerError
	}
	return socketRefused + uint16(status)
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

func (h *hub) pump(ctx context.Context, conn *websocket.Conn, sub *subscriber) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-h.left:
		case <-sub.wake:
		}
		if h.hasLeft() {
			closeSocket(conn, h.goodbye, "")
			return
		}
		for _, event := range sub.take() {
			err := websocket.JSON.Send(conn, message{Event: event})
			if err != nil {
				return
			}
		}
	}
}
