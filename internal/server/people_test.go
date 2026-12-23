package server

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
)

type peopleBody struct {
	People []people.Person `json:"people"`
}

type tab struct {
	t    *testing.T
	conn *websocket.Conn
}

func dialTab(t *testing.T, client *http.Client, address, origin string) (*tab, error) {
	t.Helper()
	target, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	var pairs []string
	if client.Jar != nil {
		for _, cookie := range client.Jar.Cookies(target) {
			pairs = append(pairs, cookie.Name+"="+cookie.Value)
		}
	}
	target.Scheme = "ws"
	dialer, err := websocket.NewConfig(target.String(), origin)
	if err != nil {
		t.Fatal(err)
	}
	dialer.Header.Set("Cookie", strings.Join(pairs, "; "))
	conn, err := dialer.DialContext(t.Context())
	if err != nil {
		return nil, err
	}
	t.Cleanup(func() { _ = conn.Close() })
	return &tab{t: t, conn: conn}, nil
}

func openTab(t *testing.T, client *http.Client, address string) *tab {
	t.Helper()
	opened, err := dialTab(t, client, address, ownOrigin(t, address))
	if err != nil {
		t.Fatal(err)
	}
	opened.next()
	return opened
}

func ownOrigin(t *testing.T, address string) string {
	t.Helper()
	target, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	return "http://" + target.Host
}

func (tb *tab) next() message {
	tb.t.Helper()
	err := tb.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if err != nil {
		tb.t.Fatal(err)
	}
	var heard message
	err = websocket.JSON.Receive(tb.conn, &heard)
	if err != nil {
		tb.t.Fatalf("the tab heard nothing: %v", err)
	}
	return heard
}

func (tb *tab) hears(want string) {
	tb.t.Helper()
	got := tb.next().Event
	if got != want {
		tb.t.Fatalf("the tab heard %q, want %q", got, want)
	}
}

func (tb *tab) leave() { _ = tb.conn.Close() }

func TestEveryoneOnAPageSeesWhoElseIsThere(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<h1>Plan</h1>")
	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish: %d %+v", status, out)
	}
	ana := newGuest(t, out.link())
	status, _ = ana.request("GET", "", nil)
	if status != http.StatusOK {
		t.Fatalf("guest page: %d", status)
	}

	owner := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")
	guestTab := openTab(t, ana.client, out.link()+"api/socket?name=Ana")
	owner.hears(eventPeople)

	var seen peopleBody
	h.do("GET", "/api/pages/"+id, nil, &seen)
	if len(seen.People) != 1 || seen.People[0].Name != "Ana" || seen.People[0].Where != people.AtWifi {
		t.Fatalf("the owner sees %+v, want Ana on the wifi link", seen.People)
	}
	status, data := ana.request("GET", "api", nil)
	if status != http.StatusOK {
		t.Fatalf("guest view: %d %s", status, data)
	}
	var anaSees peopleBody
	err := json.Unmarshal(data, &anaSees)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(anaSees.People, []people.Person{people.Owner(people.AtLaptop)}) {
		t.Fatalf("Ana sees %+v, want only the owner", anaSees.People)
	}

	guestTab.leave()
	owner.hears(eventPeople)
	var after peopleBody
	h.do("GET", "/api/pages/"+id, nil, &after)
	if after.People == nil || len(after.People) != 0 {
		t.Errorf("after Ana left the owner sees %#v, want nobody", after.People)
	}
}

func TestASocketFromAnotherOriginIsRefused(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<h1>Plan</h1>")
	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish: %d %+v", status, out)
	}
	ana := newGuest(t, out.link())
	status, _ = ana.request("GET", "", nil)
	if status != http.StatusOK {
		t.Fatalf("guest page: %d", status)
	}
	for name, address := range map[string]string{
		"owner": h.http.URL + "/api/pages/" + id + "/socket",
		"guest": out.link() + "api/socket",
	} {
		client := h.http.Client()
		if name == "guest" {
			client = ana.client
		}
		_, err := dialTab(t, client, address, "http://evil.example")
		var refused *websocket.DialError
		if !errors.As(err, &refused) || !errors.Is(refused.Err, websocket.ErrBadStatus) {
			t.Errorf("%s: a socket from another origin got %v, want it refused", name, err)
		}
		opened, err := dialTab(t, client, address, ownOrigin(t, address))
		if err != nil {
			t.Fatalf("%s: a socket from its own origin: %v", name, err)
		}
		opened.next()
	}
}

func TestATabHearsTheServerVersionFirstAndAnswersPings(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("live.html", "<p>x</p>")
	address := h.http.URL + "/api/pages/" + id + "/socket"
	opened, err := dialTab(t, h.http.Client(), address, ownOrigin(t, address))
	if err != nil {
		t.Fatal(err)
	}
	first := opened.next()
	if first != (message{Version: "test", Event: eventThreads}) {
		t.Errorf("the first message = %+v", first)
	}
	err = websocket.Message.Send(opened.conn, "ping")
	if err != nil {
		t.Fatal(err)
	}
	var answer string
	err = websocket.Message.Receive(opened.conn, &answer)
	if err != nil || answer != "pong" {
		t.Errorf("answer to a ping = %q, %v", answer, err)
	}
}

func closeOf(t *testing.T, opened *tab) (code int, reason string) {
	t.Helper()
	frame, err := opened.conn.NewFrameReader()
	if err != nil {
		t.Fatal(err)
	}
	payload, err := io.ReadAll(frame)
	if err != nil || frame.PayloadType() != websocket.CloseFrame || len(payload) < 2 {
		t.Fatalf("want a close frame, got type %d %q %v", frame.PayloadType(), payload, err)
	}
	return int(binary.BigEndian.Uint16(payload)), string(payload[2:])
}

func TestATabIsToldWhyFusenStopsAndHearsNothingAfter(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("live.html", "<p>x</p>")
	address := h.http.URL + "/api/pages/" + id + "/socket"
	dial := func() *tab {
		opened, err := dialTab(t, h.http.Client(), address, ownOrigin(t, address))
		if err != nil {
			t.Fatal(err)
		}
		return opened
	}
	open := dial()
	open.next()

	h.server.hub.leave(socketUpdating, time.Second)
	h.server.hub.publish(id, eventThreads)

	for who, told := range map[string]*tab{"the open tab": open, "a tab that came while fusen stopped": dial()} {
		code, _ := closeOf(t, told)
		if code != socketUpdating {
			t.Errorf("%s was closed with %d, want %d", who, code, socketUpdating)
		}
	}
}

func TestAGuestHoldsOnlySoManyTabsOnAPage(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	err := h.server.cfg.SaveSettings(config.Settings{Limits: config.Limits{TabsPerGuest: 2, TabsPerPage: 6}})
	if err != nil {
		t.Fatal(err)
	}
	ana, ben := newGuest(t, out.link()), newGuest(t, out.link())
	ana.request("GET", "", nil)
	ben.request("GET", "", nil)
	noCookie := &http.Client{}
	address := out.link() + "api/socket"
	dial := func(client *http.Client) *tab {
		opened, dialErr := dialTab(t, client, address, ownOrigin(t, address))
		if dialErr != nil {
			t.Fatal(dialErr)
		}
		return opened
	}
	refused := func(who string, client *http.Client, want string) {
		code, reason := closeOf(t, dial(client))
		if code != socketRefused+http.StatusTooManyRequests || reason != want {
			t.Errorf("%s: closed with %d %q, want 4429 %q", who, code, reason, want)
		}
	}
	const tooMany = "Too many tabs open on this page. Close one and try again."

	first := dial(ana.client)
	first.next()
	dial(ana.client).next()
	refused("Ana's third tab", ana.client, tooMany)
	dial(ben.client).next()
	dial(noCookie).next()
	dial(noCookie).next()
	refused("a third tab with no cookie", noCookie, tooMany)
	dial(ben.client).next()
	refused("Ben's tab on a full page", ben.client, "This page is busy; refresh to see new comments")

	owner := h.http.URL + "/api/pages/" + id + "/socket"
	for range 4 {
		openTab(t, h.http.Client(), owner)
	}

	err = first.conn.Close()
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "Ana's closed tab stops counting", func() bool { return h.server.hub.viewers(guestTopic(id)) == 5 })
	dial(ana.client).next()
}
