//go:build unix

package cloudflare

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/store"
)

func TestWorkerOnWrangler(t *testing.T) {
	t.Parallel()
	if os.Getenv("FUSEN_WORKER_E2E") != "1" {
		t.Skip("set FUSEN_WORKER_E2E=1 to run the Worker in wrangler dev")
	}
	base := startWrangler(t)
	client := NewClient(&Connection{Name: "fusen-e2e", URL: base, Secret: "s3cret"})
	ctx := context.Background()

	info, err := client.Info(ctx)
	if err != nil || info.Version != "e2e" {
		t.Fatalf("info: %+v %v", info, err)
	}
	_, err = NewClient(&Connection{URL: base, Secret: "wrong"}).Info(ctx)
	if err == nil {
		t.Fatal("a wrong secret was let in")
	}

	listsAndFiles(t, client, base)
	placesThatNameTheirFile(t, client, base)

	content := "<body>" + strings.Repeat("<p>long page</p>", 200_000) + "</body>"
	token := strings.Repeat("t", 43)
	owner := store.Thread{ID: "c_00000001", PageID: "p_1", Author: store.AuthorUser, Body: "Looks good </script>", Status: store.CommentDelivered, CreatedAt: store.Now()}
	page := &Page{
		ID: "p_1", Token: token, Title: "Plan", Version: 1, Shell: []byte("<html><body>shell</body></html>"), Content: []byte(content),
		ShellPolicy: "default-src 'self'", ContentPolicy: "sandbox allow-scripts; frame-ancestors " + base,
		Threads: []store.Thread{owner}, Places: map[string]store.Place{},
	}
	err = client.Put(ctx, page)
	if err != nil {
		t.Fatal(err)
	}

	ana := &visitor{t: t, link: base + "/s/" + token + "/"}
	status, header, body := ana.do("GET", "", nil, nil)
	if status != http.StatusOK || header.Get("Content-Security-Policy") != "default-src 'self'" || ana.cookie == "" ||
		!strings.HasPrefix(body, `<html><body>shell<script type="application/json" id="fusen-view">{`) ||
		!strings.Contains(body, `"stamp":"1.0"`) || !strings.Contains(body, `Looks good \u003c/script>`) {
		t.Fatalf("shell: %d %v %q", status, header, body)
	}
	if header.Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("guest answers must not leak the link: %v", header)
	}
	got, gotHeader, served := ana.do("GET", "content", nil, nil)
	if got != http.StatusOK || served != content ||
		!strings.HasPrefix(gotHeader.Get("Content-Security-Policy"), "sandbox") || gotHeader.Get("Cache-Control") != "no-store" {
		t.Fatalf("content: %d %v, %d bytes of %d", got, gotHeader, len(served), len(content))
	}

	nudges := make(chan struct{}, 8)
	watchCtx, stopWatching := context.WithCancel(ctx)
	defer stopWatching()
	go func() { _ = client.Watch(watchCtx, func() { nudges <- struct{}{} }) }()
	awaitNudge(t, nudges, "on connecting")
	tab := dial(t, SocketURL(ana.link)+"api/socket?since=1.0", base)
	first := receive(t, tab)
	if first != `{"event":"","stamp":"1.0","version":"e2e"}` {
		t.Errorf("a guest's first message says which fusen the Worker runs: %s", first)
	}
	err = websocket.Message.Send(tab, "ping")
	if err != nil || receive(t, tab) != "pong" {
		t.Errorf("a ping should be answered: %v", err)
	}
	whoIsHere(t, client, tab, nudges, &visitor{t: t, link: ana.link})

	status, _, body = ana.do("POST", "api/comments", map[string]any{"body": "Why not SQLite?", "name": "Ana", "parentId": nil}, nil)
	if status != http.StatusOK {
		t.Fatalf("comment: %d %s", status, body)
	}
	var posted struct {
		Comment struct {
			ID      string `json:"id"`
			Mine    bool   `json:"mine"`
			GuestID string `json:"guestId"`
		} `json:"comment"`
	}
	err = json.Unmarshal([]byte(body), &posted)
	if err != nil {
		t.Fatalf("comment answer %s: %v", body, err)
	}
	commentID := posted.Comment.ID
	if !posted.Comment.Mine || posted.Comment.GuestID != "" {
		t.Errorf("posted: %+v", posted.Comment)
	}
	news := receive(t, tab)
	if news != `{"event":"threads","stamp":"1.1"}` {
		t.Errorf("Ben's tab should hear of Ana's comment: %s", news)
	}
	awaitNudge(t, nudges, "when a guest wrote")
	status, _, _ = ana.do("POST", "api/comments", map[string]any{"body": "from the page"}, map[string]string{"Origin": "null"})
	if status != http.StatusForbidden {
		t.Errorf("a write from the sandboxed page: %d", status)
	}
	status, _, _ = ana.do("POST", "api/comments", map[string]any{"body": "no header"}, map[string]string{"X-Fusen": ""})
	if status != http.StatusForbidden {
		t.Errorf("a write without x-fusen: %d", status)
	}
	status, _, body = ana.do("POST", "api/comments", "not an object", nil)
	if status != http.StatusBadRequest {
		t.Errorf("a body that isn't a JSON object: %d %s", status, body)
	}
	status, _, _ = ana.do("GET", "nope", nil, nil)
	if status != http.StatusNotFound {
		t.Errorf("a path the link doesn't have: %d", status)
	}
	ben := &visitor{t: t, link: ana.link}
	ben.do("GET", "", nil, nil)
	status, _, _ = ben.do("DELETE", "api/comments/"+commentID, nil, nil)
	if status != http.StatusForbidden {
		t.Errorf("Ben deleted Ana's comment: %d", status)
	}
	status, _, _ = ana.do("PATCH", "api/comments/"+commentID, map[string]any{"body": "mine now"}, nil)
	if status != http.StatusNotFound {
		t.Errorf("a comment can't be edited any more: %d", status)
	}
	status, _, _ = ben.do("GET", "api/socket", nil, map[string]string{"Origin": "https://elsewhere.example"})
	if status != http.StatusForbidden {
		t.Errorf("another site opened a socket: %d", status)
	}
	chatty := dial(t, SocketURL(ana.link)+"api/socket", base)
	receive(t, chatty)
	err = websocket.Message.Send(chatty, "keep me awake")
	if err != nil {
		t.Fatal(err)
	}
	message, err := receiveOrClose(chatty)
	if err == nil {
		t.Errorf("a socket that says more than ping should be closed, got %q", message)
	}

	status, _, body = ben.do("POST", "api/comments", map[string]any{"body": "Because of scale", "name": "Ben", "parentId": commentID}, nil)
	if status != http.StatusOK {
		t.Fatalf("reply: %d %s", status, body)
	}
	_, _, view := ben.do("GET", "api", nil, nil)
	if !strings.Contains(view, "Because of scale") || !strings.Contains(view, "Why not SQLite?") {
		t.Errorf("a reply must show with its parent: %s", view)
	}

	var oops struct {
		Comment struct {
			ID string `json:"id"`
		} `json:"comment"`
	}
	got, _, created := ana.do("POST", "api/comments", map[string]any{"body": "oops"}, nil)
	if got != http.StatusOK ||
		json.Unmarshal([]byte(created), &oops) != nil {
		t.Fatalf("comment: %d %s", got, created)
	}
	deleted, _, said := ana.do("DELETE", "api/comments/"+oops.Comment.ID, nil, nil)
	if deleted != http.StatusOK {
		t.Fatalf("delete: %d %s", deleted, said)
	}

	nothing := map[string][]store.Thread{}
	stale, err := client.Sync(ctx, &SyncRequest{Instance: -1, Ack: 1 << 40, Threads: nothing})
	if err != nil || len(stale.Entries) != 2 {
		t.Fatalf("a stale acknowledgement: %+v %v", stale, err)
	}

	answer, err := client.Sync(ctx, &SyncRequest{Threads: nothing})
	if err != nil || len(answer.Entries) != 2 || answer.Entries[0].ID != commentID || answer.Entries[0].GuestName != "Ana" ||
		answer.Entries[0].Body != "Why not SQLite?" || answer.Entries[1].ParentID != commentID {
		t.Fatalf("sync: %+v %v", answer, err)
	}
	asSent := func(taken *Entry) store.Comment {
		at := store.Time{Time: taken.CreatedAt}
		return store.Comment{
			ID: taken.ID, PageID: "p_1", ParentID: store.Optional(taken.ParentID), Author: store.AuthorGuest, Body: taken.Body,
			Status: store.CommentSent, GuestID: taken.GuestID, GuestName: taken.GuestName, CreatedAt: at, SentAt: &at,
		}
	}
	sent := store.Thread{Comment: asSent(&answer.Entries[0]), Replies: []store.Comment{asSent(&answer.Entries[1])}}
	answer, err = client.Sync(ctx, &SyncRequest{
		Instance: answer.Instance, Ack: answer.Rev, Threads: map[string][]store.Thread{"p_1": {owner, sent}}, Places: noPlaces("p_1"),
	})
	if err != nil || len(answer.Entries) != 0 || !slices.Equal(answer.Pages, []string{"p_1"}) {
		t.Fatalf("after acknowledging: %+v %v", answer, err)
	}
	status, _, _ = ana.do("DELETE", "api/comments/"+commentID, nil, nil)
	if status != http.StatusOK {
		t.Errorf("Ana deleting her message that the agent has and Ben answered: %d", status)
	}
	_, _, view = ben.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"withdrawn":true`) || strings.Contains(view, "Why not SQLite?") || !strings.Contains(view, "Because of scale") {
		t.Errorf("Ben should see a placeholder and his own reply: %s", view)
	}
	status, _, _ = ana.do("DELETE", "api/comments/"+commentID, nil, nil)
	if status != http.StatusConflict {
		t.Errorf("Ana deleting a placeholder again: %d", status)
	}
	answer, err = client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev, Threads: nothing})
	if err != nil || len(answer.Entries) != 1 || answer.Entries[0].ID != commentID || !answer.Entries[0].Deleted {
		t.Fatalf("fusen should hear of the delete: %+v %v", answer, err)
	}
	sent.Body, sent.Withdrawn = "", true
	answer, err = client.Sync(ctx, &SyncRequest{
		Instance: answer.Instance, Ack: answer.Rev, Threads: map[string][]store.Thread{"p_1": {owner, sent}}, Places: noPlaces("p_1"),
	})
	if err != nil || len(answer.Entries) != 0 {
		t.Fatalf("after acknowledging the delete: %+v %v", answer, err)
	}

	unseen := say(t, ana, "to be withdrawn before fusen sees it", "")
	say(t, ben, "a reply that must not be orphaned", unseen)
	status, _, _ = ana.do("DELETE", "api/comments/"+unseen, nil, nil)
	if status != http.StatusOK {
		t.Errorf("Ana withdrawing a message fusen has not taken: %d", status)
	}
	_, _, view = ben.do("GET", "api", nil, nil)
	if !strings.Contains(view, "a reply that must not be orphaned") || strings.Contains(view, "to be withdrawn") {
		t.Errorf("Ben should see a placeholder with his reply under it: %s", view)
	}
	answer, err = client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev, Threads: nothing})
	if err != nil || len(answer.Entries) != 2 || answer.Entries[0].ID != unseen || !answer.Entries[0].Withdrawn ||
		answer.Entries[0].Deleted || answer.Entries[0].Body != "" || answer.Entries[1].ParentID != unseen {
		t.Fatalf("fusen should get a placeholder and the reply to it: %+v %v", answer, err)
	}
	answer, err = client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev, Threads: nothing})
	if err != nil {
		t.Fatal(err)
	}
	_, _, view = ana.do("GET", "api", nil, nil)
	if !strings.Contains(view, "Looks good") || strings.Contains(view, `"status":"sent"`) ||
		strings.Contains(view, `"status":"delivered"`) || strings.Contains(view, "sentAt") || strings.Contains(view, "deliveredAt") {
		t.Errorf("a guest should see the threads, and nothing of the agent at work: %s", view)
	}

	answer = phoneLink(t, client, answer, ana, ben)
	left := say(t, ana, "left before the link ended", "")
	if ana.status("PUT", "api/comments/"+left+"/photo", photoOf(otherWebp)) != http.StatusOK {
		t.Error("its photo was refused")
	}

	_, err = client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev, Threads: nothing, Limits: config.Limits{TabsPerPage: 2, CommentsPerMinute: 2}})
	if err != nil {
		t.Fatal(err)
	}
	second := dial(t, SocketURL(ana.link)+"api/socket", base)
	receive(t, second)
	message, err = receiveOrClose(dial(t, SocketURL(ana.link)+"api/socket", base))
	if err == nil {
		t.Errorf("a tab past the limit should be closed, got %q", message)
	}

	refusedCommentsAreFree(t, client, base)

	stopWatching()
	if !eventually(func() bool { return !strings.Contains(ana.view(), `"key":"owner"`) }) {
		t.Errorf("the laptop's people stayed after fusen hung up: %s", ana.view())
	}

	past := time.Now().Add(-time.Minute)
	err = client.SetExpiry(ctx, "p_1", &past)
	if err != nil {
		t.Fatal(err)
	}
	status, _, body = ana.do("GET", "", nil, nil)
	if status != http.StatusGone || !strings.Contains(body, "<h1>This link has expired</h1>") || !strings.Contains(body, `href="https://fusen.example/"`) {
		t.Errorf("an expired link: %d %s", status, body)
	}
	drain(tab)
	message, err = receiveOrClose(tab)
	if err == nil {
		t.Errorf("a tab on an expired page should be closed, got %q", message)
	}
	expiredKeepsWhatWaits(t, client, answer, left)
	err = client.Delete(ctx, "p_1")
	if err != nil {
		t.Fatal(err)
	}
	status, _, body = ana.do("GET", "", nil, nil)
	if status != http.StatusNotFound || !strings.Contains(body, "<h1>This link doesn't work</h1>") {
		t.Errorf("a deleted page: %d %s", status, body)
	}
	message, err = receiveOrClose(dial(t, SocketURL(ana.link)+"api/socket", base))
	if err == nil {
		t.Errorf("a socket on a deleted page should be closed, got %q", message)
	}
	alarmCleansUp(t, client, base)
}

// expiredKeepsWhatWaits checks an expired page with a comment fusen has not taken: fusen still gets it, and the page
// can't be extended or opened on a phone.
func expiredKeepsWhatWaits(t *testing.T, client *Client, answer SyncResponse, waiting string) {
	t.Helper()
	ctx := context.Background()
	got, err := client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev})
	if err != nil || !slices.ContainsFunc(got.Entries, func(entry Entry) bool { return entry.ID == waiting }) {
		t.Errorf("a comment left before the link ended: %+v %v", got, err)
	}
	photo, err := client.Blob(ctx, "p_1", BlobPhotos, idOf(otherWebp))
	if err != nil || !bytes.Equal(photo, otherWebp) {
		t.Errorf("its photo: %q %v", photo, err)
	}
	later := time.Now().Add(time.Hour)
	err = client.SetExpiry(ctx, "p_1", &later)
	if err == nil {
		t.Error("an expired page was extended")
	}
	err = client.SetPhone(ctx, "p_1", strings.Repeat("a", 64))
	if err == nil {
		t.Error("an expired page was opened on a phone")
	}
}

// alarmCleansUp ends a link and syncs nothing: only the Worker's alarm can empty the page. A comment still on its way
// then is refused.
func alarmCleansUp(t *testing.T, client *Client, base string) {
	t.Helper()
	ctx := context.Background()
	token := strings.Repeat("a", 43)
	err := client.PutBlob(ctx, "p_4", BlobPhotos, idOf(webp), webp)
	if err != nil {
		t.Fatal(err)
	}
	err = client.Put(ctx, &Page{
		ID: "p_4", Token: token, Title: "Plan", Version: 1, Shell: []byte("<html><body>shell</body></html>"),
		Content: []byte("<body></body>"), ShellPolicy: "default-src 'self'", ContentPolicy: "sandbox",
		Threads: []store.Thread{{
			ID: "c_00000001", PageID: "p_4", Author: store.AuthorUser, Body: "public", CreatedAt: store.Now(),
			Photo: &store.Photo{ID: idOf(webp), Width: 10, Height: 10},
		}},
		Places: map[string]store.Place{},
	})
	if err != nil {
		t.Fatal(err)
	}
	ana := &visitor{t: t, link: base + "/s/" + token + "/"}
	ana.do("GET", "", nil, nil)
	finish := slowComment(t, ana)
	ana.view()

	past := time.Now().Add(-time.Minute)
	err = client.SetExpiry(ctx, "p_4", &past)
	if err != nil {
		t.Fatal(err)
	}
	isEmptied := func() bool {
		there, failed := client.Blobs(ctx, "p_4")
		return failed == nil && len(there.Photos) == 0
	}
	if !eventually(isEmptied) {
		t.Fatal("the alarm did not empty an expired page")
	}
	gone := ana.status("GET", "", nil)
	if gone != http.StatusGone {
		t.Errorf("an expired link with nothing waiting: %d, want 410", gone)
	}
	status := finish()
	got, err := client.Sync(ctx, &SyncRequest{})
	if err != nil || status == http.StatusOK || slices.ContainsFunc(got.Entries, func(entry Entry) bool { return entry.PageID == "p_4" }) {
		t.Errorf("a comment that arrived after the link ended: %d %+v %v", status, got, err)
	}
}

// slowComment starts a comment and holds its body back until finish is called, which returns the answer's status.
func slowComment(t *testing.T, who *visitor) (finish func() int) {
	t.Helper()
	body, send := io.Pipe()
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, who.link+"api/comments", body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Fusen", "1")
	req.Header.Set("Cookie", who.cookie)
	answered := make(chan int, 1)
	go func() {
		resp, failed := http.DefaultClient.Do(req)
		if failed != nil {
			t.Error(failed)
			answered <- 0
			return
		}
		_ = resp.Body.Close()
		answered <- resp.StatusCode
	}()
	_, err = send.Write([]byte(`{"body":`))
	if err != nil {
		t.Fatal(err)
	}
	return func() int {
		_, err := send.Write([]byte(`"too late"}`))
		if err != nil {
			t.Fatal(err)
		}
		err = send.Close()
		if err != nil {
			t.Fatal(err)
		}
		return <-answered
	}
}

func say(t *testing.T, who *visitor, body, parentID string) string {
	t.Helper()
	status, _, answer := who.do("POST", "api/comments", map[string]any{"body": body, "parentId": parentID}, nil)
	var posted struct {
		Comment struct {
			ID string `json:"id"`
		} `json:"comment"`
	}
	err := json.Unmarshal([]byte(answer), &posted)
	if status != http.StatusOK || err != nil {
		t.Fatalf("comment %q: %d %s %v", body, status, answer, err)
	}
	return posted.Comment.ID
}

func whoIsHere(t *testing.T, client *Client, tab *websocket.Conn, nudges <-chan struct{}, ben *visitor) {
	t.Helper()
	ctx := context.Background()
	ben.do("GET", "", nil, nil)
	benTab := ben.dial("api/socket?name=Ben")
	receive(t, benTab)
	hearsPeople(t, tab, "when Ben came")
	awaitNudge(t, nudges, "when Ben came")

	raj := people.Guest("g1", "Raj", people.AtWifi)
	laptop := []people.Person{people.Owner(people.AtLaptop), raj}
	answer, err := client.Sync(ctx, &SyncRequest{Threads: map[string][]store.Thread{}, People: map[string][]people.Person{"p_1": laptop}})
	if err != nil {
		t.Fatal(err)
	}
	there := answer.People["p_1"]
	if len(there) != 2 || there[0].Name != "Guest" || there[1].Name != "Ben" || there[1].Where != people.AtCloudflare {
		t.Errorf("the Worker says %+v are on the page, want a guest and Ben", there)
	}
	hearsPeople(t, tab, "when the laptop's people came")
	hearsPeople(t, benTab, "when the laptop's people came")
	var seen struct {
		People []people.Person `json:"people"`
	}
	err = json.Unmarshal([]byte(ben.view()), &seen)
	if err != nil {
		t.Fatal(err)
	}
	if len(seen.People) != 3 || seen.People[0] != laptop[0] || seen.People[1] != raj || seen.People[2] != there[0] {
		t.Errorf("Ben sees %+v, want the owner, Raj and the other guest, not himself", seen.People)
	}

	_ = benTab.Close()
	hearsPeople(t, tab, "when Ben left")
	answer, err = client.Sync(ctx, &SyncRequest{Threads: map[string][]store.Thread{}})
	if err != nil || len(answer.People["p_1"]) != 1 {
		t.Errorf("after Ben left the Worker says %+v (%v)", answer.People, err)
	}
}

func hearsPeople(t *testing.T, conn *websocket.Conn, when string) {
	t.Helper()
	message := receive(t, conn)
	if !strings.HasPrefix(message, `{"event":"people"`) {
		t.Errorf("a tab should hear about people %s, got %s", when, message)
	}
}

func eventually(isDone func() bool) bool {
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(200 * time.Millisecond) {
		if isDone() {
			return true
		}
	}
	return false
}

func phoneLink(t *testing.T, client *Client, answer SyncResponse, ana, ben *visitor) SyncResponse {
	t.Helper()
	ctx := context.Background()
	code := "a-phone-code-only-fusen-knows"
	sum := sha256.Sum256([]byte(code))
	err := client.SetPhone(ctx, "p_1", hex.EncodeToString(sum[:]))
	if err != nil {
		t.Fatal(err)
	}
	phone := &visitor{t: t, link: ana.link}
	status, _, body := phone.do("GET", "?phone="+code, nil, nil)
	if status != http.StatusOK || !strings.Contains(body, "Open as owner") {
		t.Errorf("opening the link shows the button: %d %s", status, body)
	}
	_, _, view := phone.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"role":"guest"`) {
		t.Errorf("opening the link must not claim it: %s", view)
	}
	status, _, _ = phone.do("POST", "api/phone", map[string]any{"code": "wrong"}, nil)
	if status != http.StatusForbidden {
		t.Errorf("a wrong code: %d", status)
	}
	status, _, body = phone.do("POST", "api/phone", map[string]any{"code": code}, nil)
	if status != http.StatusOK {
		t.Fatalf("the phone claiming its link: %d %s", status, body)
	}
	_, _, view = phone.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"role":"owner"`) {
		t.Fatalf("the phone after claiming: %s", view)
	}
	status, _, _ = phone.do("POST", "api/phone", map[string]any{"code": code}, nil)
	if status != http.StatusOK {
		t.Errorf("claiming again from the same device: %d", status)
	}
	status, _, _ = ben.do("POST", "api/phone", map[string]any{"code": code}, nil)
	if status != http.StatusConflict {
		t.Errorf("a second device took the phone link: %d", status)
	}
	status, _, _ = ana.do("POST", "api/comments", map[string]any{"body": "Do it", "ask": true}, nil)
	if status != http.StatusForbidden {
		t.Errorf("a guest asked the agent: %d", status)
	}
	status, _, body = phone.do("POST", "api/comments", map[string]any{"body": "Fix the title", "anchor": nil, "ask": true, "private": true}, nil)
	var question struct {
		Comment struct {
			ID string `json:"id"`
		} `json:"comment"`
	}
	if status != http.StatusOK || json.Unmarshal([]byte(body), &question) != nil {
		t.Fatalf("the owner's private question: %d %s", status, body)
	}
	_, _, view = ana.do("GET", "api", nil, nil)
	if strings.Contains(view, "Fix the title") {
		t.Errorf("a guest sees the owner's private question: %s", view)
	}
	threadID := "c_00000001"
	status, _, body = phone.do("POST", "api/comments/"+threadID+"/resolve", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("resolve: %d %s", status, body)
	}
	status, _, body = phone.do("POST", "api/comments/"+threadID+"/reopen", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("reopen: %d %s", status, body)
	}
	_, _, view = phone.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"status":"sent"`) || !strings.Contains(view, `"private":true`) {
		t.Errorf("the phone should see its private question waiting for the agent: %s", view)
	}
	status, _, _ = phone.do("DELETE", "api/comments/"+question.Comment.ID, nil, nil)
	if status != http.StatusOK {
		t.Errorf("the phone couldn't delete a question for the agent: %d", status)
	}
	_, _, view = phone.do("GET", "api", nil, nil)
	if strings.Contains(view, "Fix the title") {
		t.Errorf("a question the phone deleted is still shown: %s", view)
	}
	status, _, _ = ana.do("POST", "api/comments/"+threadID+"/resolve", nil, nil)
	if status != http.StatusForbidden {
		t.Errorf("a guest resolved a thread: %d", status)
	}
	var written struct {
		Comment struct {
			ID string `json:"id"`
		} `json:"comment"`
	}
	status, _, body = ana.do("POST", "api/comments", map[string]any{"body": "Delete me"}, nil)
	if status != http.StatusOK || json.Unmarshal([]byte(body), &written) != nil {
		t.Fatalf("Ana's comment: %d %s", status, body)
	}
	status, _, _ = ben.do("DELETE", "api/comments/"+written.Comment.ID, nil, nil)
	if status != http.StatusForbidden {
		t.Errorf("a guest deleted another guest's comment: %d", status)
	}
	status, _, body = phone.do("DELETE", "api/comments/"+written.Comment.ID, nil, nil)
	if status != http.StatusOK {
		t.Fatalf("the phone deleting a guest's comment: %d %s", status, body)
	}
	_, _, view = ana.do("GET", "api", nil, nil)
	if strings.Contains(view, "Delete me") {
		t.Errorf("a comment the phone deleted is still shown: %s", view)
	}
	next, err := client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev, Threads: map[string][]store.Thread{}})
	if err != nil || len(next.Entries) != 6 || next.Entries[0].Author != "user" || next.Entries[0].GuestName != "" ||
		!next.Entries[0].Ask || !next.Entries[0].Private ||
		next.Entries[1].Kind != "resolve" || next.Entries[1].Target != threadID ||
		next.Entries[2].Kind != "reopen" || next.Entries[2].Target != threadID ||
		next.Entries[3].Kind != "delete" || next.Entries[3].Target != question.Comment.ID ||
		next.Entries[4].ID != written.Comment.ID || next.Entries[4].Kind != "" ||
		next.Entries[5].Kind != "delete" || next.Entries[5].Target != written.Comment.ID {
		t.Fatalf("fusen should get what the owner did: %+v %v", next, err)
	}
	replacePhone(t, client, phone)
	dropErr := client.DropPhone(ctx, "p_1")
	if dropErr != nil {
		t.Fatal(dropErr)
	}
	_, _, view = phone.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"role":"guest"`) || !strings.Contains(view, `"isPhoneReplaced":false`) {
		t.Errorf("the phone after the link was turned off is a plain guest: %s", view)
	}
	answer, err = client.Sync(ctx, &SyncRequest{Instance: next.Instance, Ack: next.Rev, Threads: map[string][]store.Thread{}})
	if err != nil {
		t.Fatal(err)
	}
	return answer
}

// replacePhone makes a new phone code: the old phone is a guest that is told why, until it opens a code again.
func replacePhone(t *testing.T, client *Client, phone *visitor) {
	t.Helper()
	code := "a-second-phone-code"
	sum := sha256.Sum256([]byte(code))
	err := client.SetPhone(context.Background(), "p_1", hex.EncodeToString(sum[:]))
	if err != nil {
		t.Fatal(err)
	}
	_, _, view := phone.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"role":"guest"`) || !strings.Contains(view, `"isPhoneReplaced":true`) {
		t.Errorf("the old phone after a new code: %s", view)
	}
	status, _, body := phone.do("POST", "api/phone", map[string]any{"code": code}, nil)
	if status != http.StatusOK {
		t.Fatalf("the phone opening the new code: %d %s", status, body)
	}
	_, _, view = phone.do("GET", "api", nil, nil)
	if !strings.Contains(view, `"role":"owner"`) || !strings.Contains(view, `"isPhoneReplaced":false`) {
		t.Errorf("the phone after opening the new code: %s", view)
	}
}

func dial(t *testing.T, address, origin string) *websocket.Conn {
	t.Helper()
	conn, err := websocket.Dial(address, "", origin)
	if err != nil {
		t.Fatalf("dial %s: %v", address, err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func receiveOrClose(conn *websocket.Conn) (string, error) {
	err := conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	if err != nil {
		return "", err
	}
	var message string
	err = websocket.Message.Receive(conn, &message)
	return message, err
}

func receive(t *testing.T, conn *websocket.Conn) string {
	t.Helper()
	message, err := receiveOrClose(conn)
	if err != nil {
		t.Fatalf("receive: %v", err)
	}
	return message
}

func drain(conn *websocket.Conn) {
	for {
		if conn.SetReadDeadline(time.Now().Add(time.Second)) != nil {
			return
		}
		var message string
		if websocket.Message.Receive(conn, &message) != nil {
			return
		}
	}
}

func wrangler(args ...string) []string {
	return append([]string{"--yes", "wrangler@4"}, args...)
}

func writeProject(dir string, worker Worker) error {
	files, err := makeBundle(worker)
	if err != nil {
		return err
	}
	settings, err := json.MarshalIndent(map[string]any{
		"name":               worker.Name,
		"main":               mainModule,
		"compatibility_date": compatibilityDate,
		"workers_dev":        true,
		"assets":             map[string]string{"directory": "public"},
		"durable_objects":    map[string]any{"bindings": []map[string]string{{"name": "PAGES", "class_name": "Pages"}}},
		"migrations":         []map[string]any{{"tag": migrationTag, "new_sqlite_classes": []string{"Pages"}}},
		"vars":               map[string]string{"FUSEN_VERSION": worker.Version},
	}, "", "  ")
	if err != nil {
		return err
	}
	written := map[string][]byte{
		"wrangler.json":   settings,
		"public/_headers": []byte(assetsHeaders),
	}
	for _, module := range files.modules {
		written[module.name] = module.data
	}
	for name, data := range files.assets {
		written["public"+name] = data
	}
	for name, data := range written {
		file := filepath.Join(dir, filepath.FromSlash(name))
		err = os.MkdirAll(filepath.Dir(file), safefile.PrivateDir)
		if err != nil {
			return err
		}
		err = os.WriteFile(file, data, safefile.PrivateFile)
		if err != nil {
			return err
		}
	}
	return nil
}

func startWrangler(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	err := writeProject(dir, Worker{Name: "fusen-e2e", Version: "e2e", Site: "https://fusen.example/"})
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(filepath.Join(dir, ".dev.vars"), []byte("OWNER_SECRET=s3cret\n"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		t.Fatalf("listening on %v, not TCP", listener.Addr())
	}
	port := addr.Port
	_ = listener.Close()
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, "npx", wrangler("dev", "--ip", "127.0.0.1", "--port", strconv.Itoa(port))...)
	cmd.Dir, cmd.Env = dir, append(os.Environ(), "WRANGLER_SEND_METRICS=false", "CI=1")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	var logs bytes.Buffer
	cmd.Stdout, cmd.Stderr = &logs, &logs
	err = cmd.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		_ = cmd.Wait()
		if strings.Contains(logs.String(), "Uncaught") {
			t.Error("the Worker threw")
		}
		if t.Failed() {
			t.Logf("wrangler:\n%s", logs.String())
		}
	})
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	for deadline := time.Now().Add(3 * time.Minute); time.Now().Before(deadline); time.Sleep(time.Second) {
		resp, err := http.Get(base + "/favicon.svg")
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return base
			}
		}
	}
	t.Fatalf("wrangler dev didn't start:\n%s", logs.String())
	return ""
}

type visitor struct {
	t      *testing.T
	link   string
	cookie string
}

func (v *visitor) view() string {
	v.t.Helper()
	_, _, body := v.do("GET", "api", nil, nil)
	return body
}

func (v *visitor) dial(path string) *websocket.Conn {
	v.t.Helper()
	origin, _, _ := strings.Cut(v.link, "/s/")
	socket, err := websocket.NewConfig(SocketURL(v.link)+path, origin)
	if err != nil {
		v.t.Fatal(err)
	}
	socket.Header = http.Header{"Cookie": {v.cookie}}
	conn, err := socket.DialContext(context.Background())
	if err != nil {
		v.t.Fatalf("dial %s: %v", path, err)
	}
	v.t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func (v *visitor) do(method, path string, payload any, headers map[string]string) (status int, header http.Header, body string) {
	v.t.Helper()
	var reader io.Reader = http.NoBody
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			v.t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, v.link+path, reader)
	if err != nil {
		v.t.Fatal(err)
	}
	req.Header.Set("X-Fusen", "1")
	req.Header.Set("Content-Type", "application/json")
	if v.cookie != "" {
		req.Header.Set("Cookie", v.cookie)
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		v.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, _ := io.ReadAll(resp.Body)
	set := resp.Header.Get("Set-Cookie")
	if set != "" {
		v.cookie, _, _ = strings.Cut(set, ";")
	}
	return resp.StatusCode, resp.Header, string(data)
}

func refusedCommentsAreFree(t *testing.T, client *Client, base string) {
	t.Helper()
	ctx := context.Background()
	token := strings.Repeat("u", 43)
	err := client.Put(ctx, &Page{
		ID: "p_2", Token: token, Title: "Plan", Version: 1, Shell: []byte("<html><body>shell</body></html>"),
		Content: []byte("<body></body>"), Threads: []store.Thread{}, Places: map[string]store.Place{},
		ShellPolicy: "default-src 'self'", ContentPolicy: "sandbox",
	})
	if err != nil {
		t.Fatal(err)
	}
	cora := &visitor{t: t, link: base + "/s/" + token + "/"}
	cora.do("GET", "", nil, nil)
	for _, refused := range []map[string]any{{"body": "  "}, {"body": "hi", "parentId": "c_00000000"}, {"body": "hi", "anchor": 1}} {
		status, _, body := cora.do("POST", "api/comments", refused, nil)
		if status < 400 || status == http.StatusTooManyRequests {
			t.Fatalf("%v: %d %s, want a refusal that is not about the rate", refused, status, body)
		}
	}
	for i, want := range []int{http.StatusOK, http.StatusOK, http.StatusTooManyRequests} {
		status, _, body := cora.do("POST", "api/comments", map[string]any{"body": "hi"}, nil)
		if status != want {
			t.Errorf("comment %d after the refused ones: %d %s, want %d", i+1, status, body, want)
		}
	}
}

func noPlaces(pageID string) map[string]map[string]store.Place {
	return map[string]map[string]store.Place{pageID: {}}
}

func idOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

var (
	webp      = []byte("RIFF\x04\x00\x00\x00WEBPVP8 ")
	otherWebp = []byte("RIFF\x04\x00\x00\x00WEBPVP8L")
	afterWebp = []byte("RIFF\x04\x00\x00\x00WEBPVP8X")
)

func photoOf(image []byte) map[string]any {
	return map[string]any{"image": image, "width": 10, "height": 10, "says": "abc"}
}

type shownView struct {
	Version struct {
		Source    string `json:"source"`
		FileCheck string `json:"fileCheck"`
	} `json:"version"`
	Places  map[string]store.Place `json:"places"`
	Threads []struct {
		ID    string       `json:"id"`
		Photo *store.Photo `json:"photo"`
	} `json:"threads"`
}

func (v *visitor) shown() shownView {
	v.t.Helper()
	var shown shownView
	err := json.Unmarshal([]byte(v.view()), &shown)
	if err != nil {
		v.t.Fatal(err)
	}
	return shown
}

func (v *visitor) status(method, path string, payload any) int {
	v.t.Helper()
	status, _, _ := v.do(method, path, payload, nil)
	return status
}

// listsAndFiles publishes a page whose lists name readings and photos, and takes what a guest sends of them.
func listsAndFiles(t *testing.T, client *Client, base string) {
	t.Helper()
	ctx := context.Background()
	reading, secret := []byte(`[["Total",false,true]]`), []byte(`[["Secret",false,true]]`)
	ownersPlace := store.Place{Source: "s1", Reading: idOf(reading), Memory: json.RawMessage(`{"from":0}`)}
	owner := store.Thread{
		ID: "c_00000001", PageID: "p_3", Author: store.AuthorUser, Body: "public", CreatedAt: store.Now(),
		Photo: &store.Photo{ID: idOf(webp), Width: 10, Height: 10},
		Replies: []store.Comment{{
			ID: "c_00000003", PageID: "p_3", ParentID: "c_00000001", Author: store.AuthorAgent, Body: "done",
			CreatedAt: store.Now(),
		}},
		// A change the published version doesn't have, so a link is not told of it.
		Changes: []store.Change{{
			Photo: store.Photo{ID: idOf(afterWebp), Width: 10, Height: 10}, Answer: "c_00000003", AheadOf: 1,
			CreatedAt: store.Now(),
		}},
	}
	private := store.Thread{ID: "c_00000002", PageID: "p_3", Author: store.AuthorUser, Body: "private", Private: true, CreatedAt: store.Now()}
	places := map[string]store.Place{
		owner.ID: ownersPlace, private.ID: {Source: "s1", Reading: idOf(secret), Memory: json.RawMessage(`{}`)},
	}
	token := strings.Repeat("f", 43)
	page := &Page{
		ID: "p_3", Token: token, Title: "Plan", Version: 1, Source: "s1", Shell: []byte("<html><body>shell</body></html>"),
		Content: []byte("<body></body>"), ShellPolicy: "default-src 'self'", ContentPolicy: "sandbox",
		Threads: []store.Thread{owner, private}, Places: places,
	}

	err := client.Put(ctx, page)
	if err == nil {
		t.Fatal("a page was taken without the files it names")
	}
	ownerFiles(t, client, reading)
	for _, data := range [][]byte{reading, secret} {
		err = client.PutBlob(ctx, "p_3", BlobReadings, idOf(data), data)
		if err != nil {
			t.Fatal(err)
		}
	}
	err = client.Put(ctx, page)
	if err == nil {
		t.Fatal("a page was taken without the photo it names")
	}
	for _, image := range [][]byte{webp, afterWebp} {
		err = client.PutBlob(ctx, "p_3", BlobPhotos, idOf(image), image)
		if err != nil {
			t.Fatal(err)
		}
	}
	err = client.Put(ctx, page)
	if err != nil {
		t.Fatal(err)
	}

	ana, ben := &visitor{t: t, link: base + "/s/" + token + "/"}, &visitor{t: t, link: base + "/s/" + token + "/"}
	ana.do("GET", "", nil, nil)
	ben.do("GET", "", nil, nil)
	shown := ana.shown()
	if len(shown.Places) != 1 || shown.Places[owner.ID].Reading != idOf(reading) || len(shown.Threads) != 1 {
		t.Errorf("a guest is shown %+v", shown)
	}
	guestFiles(t, ana, reading, secret)
	guestSends(t, client, ana, ben, page)
	err = client.Delete(ctx, "p_3")
	if err != nil {
		t.Fatal(err)
	}
}

func ownerFiles(t *testing.T, client *Client, reading []byte) {
	t.Helper()
	ctx := context.Background()
	err := client.PutBlob(ctx, "p_3", BlobReadings, idOf([]byte("other")), reading)
	if err == nil {
		t.Error("bytes were kept under an id that isn't theirs")
	}
	tooBig := bytes.Repeat([]byte("a"), 1<<20+1)
	err = client.PutBlob(ctx, "p_3", BlobReadings, idOf(tooBig), tooBig)
	if err == nil {
		t.Error("a reading over the limit was kept")
	}
	err = client.PutBlob(ctx, "p_3", "files", idOf(reading), reading)
	if err == nil {
		t.Error("an unknown kind was kept")
	}
	err = client.PutBlob(ctx, "p_3", BlobReadings, idOf(reading), reading)
	if err != nil {
		t.Fatal(err)
	}
	there, err := client.Blobs(ctx, "p_3")
	if err != nil || !slices.Equal(there.Readings, []string{idOf(reading)}) || len(there.Photos) != 0 {
		t.Fatalf("what the Worker has: %+v %v", there, err)
	}
	data, err := client.Blob(ctx, "p_3", BlobReadings, idOf(reading))
	if err != nil || !bytes.Equal(data, reading) {
		t.Errorf("got back %q %v", data, err)
	}
	_, err = client.Blob(ctx, "p_3", BlobPhotos, idOf(reading))
	if !errors.Is(err, ErrNoBlob) {
		t.Errorf("a file the Worker lacks: %v", err)
	}
}

func guestFiles(t *testing.T, ana *visitor, reading, secret []byte) {
	t.Helper()
	status, header, body := ana.do("GET", "api/readings/"+idOf(reading), nil, nil)
	if status != http.StatusOK || body != string(reading) || header.Get("Content-Type") != "application/json" ||
		header.Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Errorf("a reading: %d %v %q", status, header, body)
	}
	status, header, body = ana.do("GET", "api/photos/"+idOf(webp), nil, nil)
	if status != http.StatusOK || body != string(webp) || header.Get("Content-Type") != "image/webp" {
		t.Errorf("a photo: %d %v %q", status, header, body)
	}
	for _, path := range []string{"api/readings/" + idOf(secret), "api/readings/" + idOf(webp), "api/photos/" + idOf(reading), "api/photos/" + idOf(afterWebp)} {
		status = ana.status("GET", path, nil)
		if status != http.StatusNotFound {
			t.Errorf("%s: %d, want 404", path, status)
		}
	}
}

// guestSends posts comments with places and a photo, and checks what fusen gets of them.
func guestSends(t *testing.T, client *Client, ana, ben *visitor, page *Page) {
	t.Helper()
	ctx := context.Background()
	mine := json.RawMessage(`[["Mine",false,true]]`)
	placedOn := func(source string) map[string]any {
		return map[string]any{
			"body": "here", "place": map[string]any{"source": source, "memory": map[string]any{"from": 0}}, "reading": mine,
		}
	}
	status, _, body := ana.do("POST", "api/comments", placedOn("s1"), nil)
	var posted struct {
		Comment struct {
			ID    string `json:"id"`
			Place any    `json:"place"`
		} `json:"comment"`
	}
	err := json.Unmarshal([]byte(body), &posted)
	if status != http.StatusOK || err != nil || posted.Comment.Place != nil {
		t.Fatalf("a comment with a place: %d %s %v", status, body, err)
	}
	placed := posted.Comment.ID
	status, _, body = ana.do("POST", "api/comments", placedOn("an older copy"), nil)
	if status != http.StatusConflict || !strings.Contains(body, "click the part again") {
		t.Errorf("a comment placed on an older copy: %d %s", status, body)
	}
	onReply := placedOn("s1")
	onReply["parentId"] = placed
	status, _, body = ana.do("POST", "api/comments", onReply, nil)
	if status != http.StatusBadRequest {
		t.Errorf("a reply with a place: %d %s", status, body)
	}
	deletedAtOnce(t, client, ana, placedOn("s1"))
	bare := say(t, ana, "on the page as a whole", "")
	shown := ben.shown()
	if shown.Places[placed].Reading != idOf(mine) || ben.status("GET", "api/readings/"+idOf(mine), nil) != http.StatusOK {
		t.Errorf("another guest is shown %+v", shown.Places)
	}

	photo := "api/comments/" + placed + "/photo"
	for who, want := range map[*visitor]int{ben: http.StatusNotFound, ana: http.StatusOK} {
		got := who.status("PUT", photo, photoOf(otherWebp))
		if got != want {
			t.Errorf("a photo: %d, want %d", got, want)
		}
	}
	status, _, body = ana.do("PUT", photo, photoOf(webp), nil)
	if status != http.StatusConflict || !strings.Contains(body, `"code":"taken"`) {
		t.Errorf("a second photo: %d %s", status, body)
	}
	if ana.status("PUT", "api/comments/"+bare+"/photo", photoOf([]byte("\x89PNG"))) != http.StatusBadRequest {
		t.Error("a PNG was kept")
	}

	answer, err := client.Sync(ctx, &SyncRequest{})
	if err != nil || len(answer.Entries) != 3 {
		t.Fatalf("sync: %+v %v", answer, err)
	}
	first, second, followed := answer.Entries[0], answer.Entries[1], answer.Entries[2]
	if first.ID != placed || first.Place == nil || first.Place.Reading != idOf(mine) || first.Place.Source != "s1" || second.Place != nil {
		t.Fatalf("comments: %+v %+v", first, second)
	}
	if followed.Kind != "photo" || followed.Target != placed || followed.Photo == nil || followed.Photo.ID != idOf(otherWebp) || followed.Photo.Width != 10 {
		t.Fatalf("the photo: %+v", followed)
	}
	data, err := client.Blob(ctx, "p_3", BlobPhotos, followed.Photo.ID)
	if err != nil || !bytes.Equal(data, otherWebp) {
		t.Errorf("the guest's photo: %q %v", data, err)
	}
	takenThenDeleted(t, client, ana, page, answer)
}

// deletedAtOnce checks that a comment deleted before fusen heard of it leaves no file behind.
func deletedAtOnce(t *testing.T, client *Client, ana *visitor, comment map[string]any) {
	t.Helper()
	comment["reading"] = json.RawMessage(`[["Not for long",false,true]]`)
	files := func() int {
		there, err := client.Blobs(context.Background(), "p_3")
		if err != nil {
			t.Fatal(err)
		}
		return len(there.Readings)
	}
	before := files()
	status, _, body := ana.do("POST", "api/comments", comment, nil)
	var posted struct {
		Comment struct {
			ID string `json:"id"`
		} `json:"comment"`
	}
	err := json.Unmarshal([]byte(body), &posted)
	if status != http.StatusOK || err != nil || files() != before+1 {
		t.Fatalf("a comment with a file: %d %s %v, %d files", status, body, err, files())
	}
	status = ana.status("DELETE", "api/comments/"+posted.Comment.ID, nil)
	if status != http.StatusOK || files() != before {
		t.Errorf("deleted: %d, %d files of %d left", status, files(), before)
	}
}

// takenThenDeleted checks the Worker with lists: it refuses one that names a missing file, drops what nothing names,
// tells nobody a place of another copy than it shows, and tells fusen of a photo and a delete after a comment it took.
func takenThenDeleted(t *testing.T, client *Client, ana *visitor, page *Page, answer SyncResponse) {
	t.Helper()
	ctx := context.Background()
	id := say(t, ana, "taken before its photo", "")
	answer, err := client.Sync(ctx, &SyncRequest{Instance: answer.Instance, Ack: answer.Rev})
	if err != nil || len(answer.Entries) != 1 {
		t.Fatalf("the new comment: %+v %v", answer, err)
	}
	taken := store.Thread{
		ID: id, PageID: "p_3", Author: store.AuthorGuest, Body: "taken before its photo",
		GuestID: answer.Entries[0].GuestID, CreatedAt: store.Now(),
	}
	lists := func(places map[string]store.Place) *SyncRequest {
		return &SyncRequest{
			Instance: answer.Instance, Ack: answer.Rev, Threads: map[string][]store.Thread{"p_3": {taken}},
			Places: map[string]map[string]store.Place{"p_3": places},
		}
	}
	refused, err := client.Sync(ctx, lists(map[string]store.Place{id: {Source: "s1", Reading: idOf([]byte("never sent"))}}))
	if err != nil || !slices.Equal(refused.Missing, []string{"p_3"}) || len(ana.shown().Places) == 0 {
		t.Fatalf("a list naming a missing file: %+v %v", refused, err)
	}
	took, err := client.Sync(ctx, lists(map[string]store.Place{id: page.Places["c_00000001"]}))
	if err != nil || len(took.Missing) != 0 || len(took.Entries) != 0 {
		t.Fatalf("a whole list: %+v %v", took, err)
	}
	there, err := client.Blobs(ctx, "p_3")
	if err != nil || !slices.Equal(there.Readings, []string{page.Places["c_00000001"].Reading}) || len(there.Photos) != 0 {
		t.Errorf("files nothing names stayed: %+v %v", there, err)
	}
	kept := page.Places["c_00000001"]
	kept.Source = "another copy"
	carried, err := client.Sync(ctx, lists(map[string]store.Place{id: kept}))
	if err != nil || len(carried.Missing) != 0 || ana.shown().Places[id].Reading != kept.Reading {
		t.Errorf("a place of another copy with its reading: %+v, %+v %v", ana.shown().Places, carried, err)
	}
	if ana.status("PUT", "api/comments/"+id+"/photo", photoOf(webp)) != http.StatusOK || ana.status("DELETE", "api/comments/"+id, nil) != http.StatusOK {
		t.Fatal("photo, then delete")
	}
	next, err := client.Sync(ctx, &SyncRequest{Instance: carried.Instance, Ack: carried.Rev})
	if err != nil || len(next.Entries) != 2 || next.Entries[0].Target != id || next.Entries[0].Photo == nil || !next.Entries[1].Deleted {
		t.Errorf("fusen should hear of the photo, then of the delete: %+v %v", next.Entries, err)
	}
}

// placesThatNameTheirFile publishes a page whose comment's place names its file, and takes a guest's that does.
func placesThatNameTheirFile(t *testing.T, client *Client, base string) {
	t.Helper()
	ctx := context.Background()
	source, token := strings.Repeat("5", 64), strings.Repeat("s", 43)
	owner := store.Thread{ID: "c_00000001", PageID: "p_4", Author: store.AuthorUser, Body: "public", CreatedAt: store.Now()}
	page := &Page{
		ID: "p_4", Token: token, Title: "Plan", Version: 1, Source: source, FileCheck: "1x2y", Shell: []byte("<html><body>shell</body></html>"),
		Content: []byte("<body><p>Total</p></body>"), ShellPolicy: "default-src 'self'", ContentPolicy: "sandbox",
		Threads: []store.Thread{owner}, Places: map[string]store.Place{owner.ID: {Source: source, File: "1x2y", Memory: json.RawMessage(`{"from":0}`)}},
	}
	err := client.Put(ctx, page)
	if err != nil {
		t.Fatal(err)
	}
	ana := &visitor{t: t, link: base + "/s/" + token + "/"}
	ana.do("GET", "", nil, nil)
	shown := ana.shown().Places[owner.ID]
	if shown.File != "1x2y" || shown.Reading != "" {
		t.Errorf("a guest is shown %+v", shown)
	}
	told := ana.shown().Version
	if told.Source != source || told.FileCheck != "1x2y" {
		t.Errorf("a guest is told of the copy %+v", told)
	}
	status := ana.status("GET", "api/sources/"+source, nil)
	if status != http.StatusNotFound {
		t.Errorf("a link asked for a source: %d", status)
	}
	status, _, body := ana.do("POST", "api/comments", map[string]any{
		"body": "here", "place": map[string]any{"source": source, "memory": map[string]any{"from": 0}, "file": "3z4w"},
	}, nil)
	if status != http.StatusOK {
		t.Fatalf("a comment that names the file: %d %s", status, body)
	}
	answer, err := client.Sync(ctx, &SyncRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var taken *store.Place
	for i := range answer.Entries {
		if answer.Entries[i].PageID == "p_4" {
			taken = answer.Entries[i].Place
		}
	}
	there, err := client.Blobs(ctx, "p_4")
	if taken == nil || taken.File != "3z4w" || taken.Reading != "" || taken.Source != source || err != nil || len(there.Readings) != 0 {
		t.Fatalf("fusen hears %+v, the Worker keeps %+v %v", taken, there, err)
	}
	err = client.Delete(ctx, "p_4")
	if err != nil {
		t.Fatal(err)
	}
}
