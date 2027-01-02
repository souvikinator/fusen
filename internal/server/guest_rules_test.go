package server

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/store"
)

func loadCases[T any](t *testing.T, file string) []T {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "test", "rules", file))
	if err != nil {
		t.Fatal(err)
	}
	var cases []T
	err = json.Unmarshal(data, &cases)
	if err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatalf("%s: no cases", file)
	}
	return cases
}

type shorthand struct {
	value   any
	present bool
}

func (s *shorthand) UnmarshalJSON(data []byte) error {
	var value any
	err := json.Unmarshal(data, &value)
	if err != nil {
		return err
	}
	s.value, s.present = expand(value), true
	return nil
}

func expand(value any) any {
	switch v := value.(type) {
	case []any:
		items := make([]any, len(v))
		for i, item := range v {
			items[i] = expand(item)
		}
		return items
	case map[string]any:
		times, _ := v["times"].(float64)
		repeated, isRepeat := v["$repeat"].(string)
		if isRepeat {
			return strings.Repeat(repeated, int(times))
		}
		list, isList := v["$repeat"].([]any)
		if isList {
			items, _ := expand(list).([]any)
			return slices.Repeat(items, int(times))
		}
		parts, isJoin := v["$join"].([]any)
		if isJoin {
			var joined strings.Builder
			for _, part := range parts {
				text, _ := expand(part).(string)
				joined.WriteString(text)
			}
			return joined.String()
		}
		items := make(map[string]any, len(v))
		for key, item := range v {
			items[key] = expand(item)
		}
		return items
	default:
		return value
	}
}

func (s *shorthand) text() string {
	text, _ := s.value.(string)
	return text
}

func TestGuestTextMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type textCase struct {
		Name   string    `json:"name"`
		Body   shorthand `json:"body"`
		Expect struct {
			Status int       `json:"status"`
			Text   shorthand `json:"text"`
		} `json:"expect"`
	}
	for _, c := range loadCases[textCase](t, "guest-text.json") {
		got, err := guestText(c.Body.text())
		switch {
		case c.Expect.Status != 0 && err == nil:
			t.Errorf("%s: took %q, want status %d", c.Name, got, c.Expect.Status)
		case c.Expect.Status != 0 && statusOf(err) != c.Expect.Status:
			t.Errorf("%s: status %d, want %d", c.Name, statusOf(err), c.Expect.Status)
		case c.Expect.Status == 0 && err != nil:
			t.Errorf("%s: refused: %v", c.Name, err)
		case c.Expect.Status == 0 && got != c.Expect.Text.text():
			t.Errorf("%s: got %q, want %q", c.Name, got, c.Expect.Text.text())
		}
	}
}

func TestGuestNamesMatchTheSharedCases(t *testing.T) {
	t.Parallel()
	type nameCase struct {
		Name   string    `json:"name"`
		Input  shorthand `json:"input"`
		Expect shorthand `json:"expect"`
	}
	for _, c := range loadCases[nameCase](t, "guest-name.json") {
		got := guestName(c.Input.text())
		if got != c.Expect.text() {
			t.Errorf("%s: got %q, want %q", c.Name, got, c.Expect.text())
		}
	}
}

func TestGuestAnchorsMatchTheSharedCases(t *testing.T) {
	t.Parallel()
	type anchorCase struct {
		Name   string    `json:"name"`
		Anchor shorthand `json:"anchor"`
		Expect struct {
			Status int       `json:"status"`
			Anchor shorthand `json:"anchor"`
		} `json:"expect"`
	}
	for _, c := range loadCases[anchorCase](t, "guest-anchor.json") {
		var raw json.RawMessage
		if c.Anchor.present {
			var err error
			raw, err = json.Marshal(c.Anchor.value)
			if err != nil {
				t.Fatalf("%s: %v", c.Name, err)
			}
		}
		got, err := guestAnchor(raw)
		if c.Expect.Status != 0 {
			if err == nil || statusOf(err) != c.Expect.Status {
				t.Errorf("%s: got %s %v, want status %d", c.Name, got, err, c.Expect.Status)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: refused: %v", c.Name, err)
			continue
		}
		var cleaned any
		if len(got) > 0 {
			err = json.Unmarshal(got, &cleaned)
			if err != nil {
				t.Fatalf("%s: %v", c.Name, err)
			}
		}
		if !reflect.DeepEqual(cleaned, c.Expect.Anchor.value) {
			t.Errorf("%s: got %s, want %v", c.Name, got, c.Expect.Anchor.value)
		}
	}
}

func TestAGuestsPlaceMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type placeCase struct {
		Name    string    `json:"name"`
		Place   shorthand `json:"place"`
		Reading shorthand `json:"reading"`
		Expect  struct {
			Status int  `json:"status"`
			Kept   bool `json:"kept"`
		} `json:"expect"`
	}
	for _, c := range loadCases[placeCase](t, "guest-place.json") {
		body := map[string]any{}
		if c.Place.present {
			body["place"] = c.Place.value
		}
		if c.Reading.present {
			body["reading"] = c.Reading.value
		}
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		var sent guestCommentRequest
		var got *store.NewPlace
		err = decode(httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", bytes.NewReader(data)), &sent)
		if err == nil {
			got, err = placeSent(&sent.commentRequest)
		}
		switch {
		case c.Expect.Kept && (err != nil || got == nil):
			t.Errorf("%s: got %+v %v, want it kept", c.Name, got, err)
		case !c.Expect.Kept && (err == nil || statusOf(err) != c.Expect.Status):
			t.Errorf("%s: got %v, want status %d", c.Name, err, c.Expect.Status)
		}
	}
}

func TestAPlaceOnAnotherCopyMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type copyCase struct {
		Name   string `json:"name"`
		Copy   string `json:"copy"`
		Place  string `json:"place"`
		Expect struct {
			Status  int  `json:"status"`
			Allowed bool `json:"allowed"`
		} `json:"expect"`
	}
	for _, c := range loadCases[copyCase](t, "guest-copy.json") {
		var place *store.NewPlace
		if c.Place != "" {
			place = &store.NewPlace{Source: c.Place}
		}
		err := mayPlaceOnCopy(place, c.Copy)
		if c.Expect.Allowed != (err == nil) || (err != nil && statusOf(err) != c.Expect.Status) {
			t.Errorf("%s: got %v, want allowed %v or status %d", c.Name, err, c.Expect.Allowed, c.Expect.Status)
		}
	}
}

func TestAGuestsPhotoMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type photoCase struct {
		Name   string    `json:"name"`
		Photo  shorthand `json:"photo"`
		Expect struct {
			Status int  `json:"status"`
			Kept   bool `json:"kept"`
		} `json:"expect"`
	}
	for _, c := range loadCases[photoCase](t, "guest-photo.json") {
		data, err := json.Marshal(c.Photo.value)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		var sent store.NewPhoto
		err = decode(httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/", bytes.NewReader(data)), &sent)
		if err == nil {
			err = checkPhoto(&sent)
		}
		switch {
		case c.Expect.Kept && err != nil:
			t.Errorf("%s: refused: %v", c.Name, err)
		case !c.Expect.Kept && (err == nil || statusOf(err) != c.Expect.Status):
			t.Errorf("%s: got %v, want status %d", c.Name, err, c.Expect.Status)
		}
	}
}

type seenComment struct {
	ID     string `json:"id"`
	Mine   bool   `json:"mine"`
	Status string `json:"status"`
}

type seenThread struct {
	seenComment

	Replies []seenComment `json:"replies"`
}

func seen(comment store.Comment, viewer string) seenComment {
	view := asGuest(comment, viewer, 0)
	return seenComment{ID: view.ID, Mine: view.Mine, Status: string(view.Status)}
}

func loadFields(t *testing.T) []string {
	t.Helper()
	return loadCases[string](t, "guest-fields.json")
}

// guestKeys is the names of the fields a guest gets for comment, as sent.
func guestKeys(t *testing.T, comment *store.Comment, viewer string) []string {
	t.Helper()
	data, err := json.Marshal(asGuest(*comment, viewer, 0))
	if err != nil {
		t.Fatal(err)
	}
	var sent map[string]any
	err = json.Unmarshal(data, &sent)
	if err != nil {
		t.Fatal(err)
	}
	return slices.Collect(maps.Keys(sent))
}

func TestAGuestGetsExactlyTheSharedFields(t *testing.T) {
	t.Parallel()
	at := store.Now()
	everything := store.Comment{
		ID: "c_1", PageID: "p_1", Author: store.AuthorGuest, Body: "x", Anchor: json.RawMessage(`{}`),
		Status: store.CommentResolved, Private: true, AskID: "c_0", GuestName: "Ana", GuestID: "g1", Withdrawn: true,
		HandoffID: "h_1", HandedAt: &at, CreatedAt: at, SentAt: &at, DeliveredAt: &at, UnansweredAt: &at, ResolvedAt: &at,
		Photo: &store.Photo{}, Changes: []store.Change{{}}, IsHeld: true,
	}
	got := guestKeys(t, &everything, "g1")
	want := loadFields(t)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("a guest gets fields %v, want %v", got, want)
	}
}

func TestWhatAGuestSeesMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type visibilityCase struct {
		Name    string         `json:"name"`
		Viewer  string         `json:"viewer"`
		Threads []store.Thread `json:"threads"`
		Expect  []seenThread   `json:"expect"`
	}
	fields := loadFields(t)
	for _, c := range loadCases[visibilityCase](t, "guest-visibility.json") {
		got := []seenThread{}
		for i := range c.Threads {
			public, ok := sharedThread(&c.Threads[i], false)
			if !ok {
				continue
			}
			view := seenThread{seenComment: seen(public.Comment, c.Viewer), Replies: []seenComment{}}
			for _, reply := range public.Replies {
				view.Replies = append(view.Replies, seen(reply, c.Viewer))
			}
			got = append(got, view)
			for _, comment := range append([]store.Comment{public.Comment}, public.Replies...) {
				leaked := slices.DeleteFunc(guestKeys(t, &comment, c.Viewer), func(key string) bool { return slices.Contains(fields, key) })
				if len(leaked) > 0 {
					t.Errorf("%s: %s gives a guest fields outside the allowlist: %v", c.Name, comment.ID, leaked)
				}
			}
		}
		if !reflect.DeepEqual(got, c.Expect) {
			t.Errorf("%s: guest sees %+v, want %+v", c.Name, got, c.Expect)
		}
	}
}

func pageWith(t *testing.T, threads []store.Thread) (s *Server, pageID string) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "a.html")
	err = os.WriteFile(file, []byte("<p>x</p>"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	page, err := st.OpenPage(store.OpenRequest{File: file})
	if err != nil {
		t.Fatal(err)
	}
	add := func(comment *store.Comment, parentID string) {
		_, err := st.AddComment(page.ID, store.NewComment{
			ID: comment.ID, Body: cmp.Or(comment.Body, "x"), ParentID: parentID, Author: comment.Author,
			GuestID: comment.GuestID, Private: comment.Private, Withdrawn: comment.Withdrawn,
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for i := range threads {
		add(&threads[i].Comment, "")
		for j := range threads[i].Replies {
			add(&threads[i].Replies[j], threads[i].ID)
		}
		if threads[i].Status == store.CommentResolved {
			_, err := st.Resolve(page.ID, threads[i].ID)
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	return &Server{store: st}, page.ID
}

func TestReplyingMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type replyCase struct {
		Name    string         `json:"name"`
		Threads []store.Thread `json:"threads"`
		Parent  string         `json:"parent"`
		Expect  struct {
			Allowed bool `json:"allowed"`
			Status  int  `json:"status"`
		} `json:"expect"`
	}
	for _, c := range loadCases[replyCase](t, "guest-replies.json") {
		s, pageID := pageWith(t, c.Threads)
		err := s.mayGuestComment(place{pageID: pageID, parentID: c.Parent, guestID: "ana"}, config.Limits{CommentsPerPage: 1000, CommentsPerGuest: 1000}, s.isHidden)
		switch {
		case c.Expect.Allowed && err != nil:
			t.Errorf("%s: refused: %v", c.Name, err)
		case !c.Expect.Allowed && err == nil:
			t.Errorf("%s: allowed, want status %d", c.Name, c.Expect.Status)
		case !c.Expect.Allowed && statusOf(err) != c.Expect.Status:
			t.Errorf("%s: status %d, want %d", c.Name, statusOf(err), c.Expect.Status)
		}
	}
}

func TestCountingGuestCommentsMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type countCase struct {
		Name    string         `json:"name"`
		Viewer  string         `json:"viewer"`
		Threads []store.Thread `json:"threads"`
		Expect  struct {
			Count int `json:"count"`
			Mine  int `json:"mine"`
		} `json:"expect"`
	}
	for _, c := range loadCases[countCase](t, "guest-count.json") {
		s, pageID := pageWith(t, c.Threads)
		all, own := s.countGuestComments(pageID, c.Viewer)
		if all != c.Expect.Count || own != c.Expect.Mine {
			t.Errorf("%s: counted %d, %d of them the guest's; want %d and %d", c.Name, all, own, c.Expect.Count, c.Expect.Mine)
		}
	}
}

type refusalCase struct {
	Status  int    `json:"status"`
	Message string `json:"message"`
}

func (want refusalCase) check(t *testing.T, name string, err error) {
	t.Helper()
	switch {
	case want.Status == 0 && err != nil:
		t.Errorf("%s: refused: %v", name, err)
	case want.Status != 0 && (err == nil || statusOf(err) != want.Status || err.Error() != want.Message):
		t.Errorf("%s: got %v, want status %d saying %q", name, err, want.Status, want.Message)
	}
}

func TestRoomForAGuestCommentMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type roomCase struct {
		Name             string      `json:"name"`
		Viewer           string      `json:"viewer"`
		Threads          shorthand   `json:"threads"`
		CommentsPerPage  int         `json:"commentsPerPage"`
		CommentsPerGuest int         `json:"commentsPerGuest"`
		Expect           refusalCase `json:"expect"`
	}
	for _, c := range loadCases[roomCase](t, "guest-room.json") {
		raw, err := json.Marshal(c.Threads.value)
		if err != nil {
			t.Fatal(err)
		}
		var threads []store.Thread
		err = json.Unmarshal(raw, &threads)
		if err != nil {
			t.Fatal(err)
		}
		s, pageID := pageWith(t, threads)
		limits := config.Limits{CommentsPerPage: c.CommentsPerPage, CommentsPerGuest: c.CommentsPerGuest}
		c.Expect.check(t, c.Name, s.mayGuestComment(place{pageID: pageID, guestID: c.Viewer}, limits, s.isHidden))
	}
}

func TestOpeningATabMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type tabCase struct {
		Name         string      `json:"name"`
		Open         []string    `json:"open"`
		Guest        string      `json:"guest"`
		TabsPerPage  int         `json:"tabsPerPage"`
		TabsPerGuest int         `json:"tabsPerGuest"`
		Expect       refusalCase `json:"expect"`
	}
	for _, c := range loadCases[tabCase](t, "guest-tabs.json") {
		limits := config.Limits{TabsPerPage: c.TabsPerPage, TabsPerGuest: c.TabsPerGuest}
		c.Expect.check(t, c.Name, mayJoin(c.Open, c.Guest, limits))
	}
}

func TestWhoMayAskTheAgentMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type askCase struct {
		Name   string         `json:"name"`
		Viewer string         `json:"viewer"`
		Input  map[string]any `json:"input"`
		Expect struct {
			Status  int  `json:"status"`
			Ask     bool `json:"ask"`
			Private bool `json:"private"`
		} `json:"expect"`
	}
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	ana := newGuest(t, out.link())
	ana.request("GET", "", nil)
	for _, c := range loadCases[askCase](t, "guest-asks.json") {
		body := map[string]any{"body": "hi"}
		maps.Copy(body, c.Input)
		var posted struct {
			Comment store.Comment `json:"comment"`
		}
		var status int
		if c.Viewer == "guest" {
			status = ana.post("api/comments", body, &posted)
		} else {
			status = h.do("POST", "/api/pages/"+id+"/comments", body, &posted)
		}
		if status != c.Expect.Status {
			t.Errorf("%s: status %d, want %d", c.Name, status, c.Expect.Status)
			continue
		}
		if status != http.StatusOK {
			continue
		}
		saved, ok := h.server.store.Comment(posted.Comment.ID)
		if !ok || saved.IsAsk() != c.Expect.Ask || saved.Private != c.Expect.Private {
			t.Errorf("%s: saved ask=%v private=%v, want ask=%v private=%v", c.Name, saved.IsAsk(), saved.Private, c.Expect.Ask, c.Expect.Private)
		}
	}
}

func (g *guest) post(path string, body, out any) int {
	g.t.Helper()
	status, data := g.request("POST", path, body)
	if status != http.StatusOK {
		return status
	}
	err := json.Unmarshal(data, out)
	if err != nil {
		g.t.Fatal(err)
	}
	return status
}

func TestThePerMinuteLimitMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	for _, c := range loadCases[limitCase](t, "guest-limit.json") {
		c.check(t, func(key string) []bucket { return []bucket{{key: key, perMinute: c.PerMinute}} })
	}
}

func TestAGuestsOwnPerMinuteLimitMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	for _, c := range loadCases[limitCase](t, "guest-write-limit.json") {
		limits := config.Limits{CommentsPerMinute: c.PerMinute, CommentsPerGuestPerMinute: c.PerGuestPerMinute}
		c.check(t, func(guest string) []bucket { return writeBuckets("p_1", guest, limits) })
	}
}

type limitCase struct {
	Name              string   `json:"name"`
	PerMinute         int      `json:"perMinute"`
	PerGuestPerMinute int      `json:"perGuestPerMinute"`
	Calls             []string `json:"calls"`
	Seconds           []int    `json:"seconds"`
	Expect            []bool   `json:"expect"`
}

func (c *limitCase) check(t *testing.T, bucketsOf func(caller string) []bucket) {
	t.Helper()
	limiter := newLimiter()
	got := make([]bool, 0, len(c.Calls))
	start := time.Unix(0, 0)
	for i, caller := range c.Calls {
		at := start
		if i < len(c.Seconds) {
			at = start.Add(time.Duration(c.Seconds[i]) * time.Second)
		}
		got = append(got, limiter.allow(at, bucketsOf(caller)...))
	}
	if !reflect.DeepEqual(got, c.Expect) {
		t.Errorf("%s: calls pass %v, want %v", c.Name, got, c.Expect)
	}
}

func TestIdleBucketsAreForgotten(t *testing.T) {
	t.Parallel()
	limiter := newLimiter()
	start := time.Unix(0, 0)
	limits := config.Limits{CommentsPerMinute: 1000, CommentsPerGuestPerMinute: 5}
	for _, guest := range []string{"ana", "ben", "cy"} {
		limiter.allow(start, writeBuckets("p_1", guest, limits)...)
	}
	if len(limiter.windows) != 4 {
		t.Fatalf("%d buckets after three guests wrote, want theirs and the page's", len(limiter.windows))
	}
	limiter.allow(start.Add(limiterWindow), writeBuckets("p_2", "dee", limits)...)
	if len(limiter.windows) != 2 {
		t.Errorf("%d buckets a minute later, want only the latest writer's and their page's", len(limiter.windows))
	}
}

func TestAThreadsChangesMatchTheSharedCases(t *testing.T) {
	t.Parallel()
	type aheadCase struct {
		Name   string       `json:"name"`
		Copy   int          `json:"copy"`
		Thread store.Thread `json:"thread"`
		Expect []string     `json:"expect"`
	}
	for _, c := range loadCases[aheadCase](t, "guest-ahead.json") {
		told := asGuest(c.Thread.Comment, "g1", c.Copy)
		got := []string{told.Photo.ID}
		for _, change := range told.Changes {
			got = append(got, change.Photo.ID)
		}
		if !slices.Equal(got, c.Expect) {
			t.Errorf("%s: photos %v, want %v", c.Name, got, c.Expect)
		}
	}
}

func TestWhatALinkIsToldOfTheCopyMatchesTheSharedCases(t *testing.T) {
	t.Parallel()
	type versionCase struct {
		Name      string            `json:"name"`
		Source    string            `json:"source"`
		FileCheck string            `json:"fileCheck"`
		Told      map[string]string `json:"told"`
	}
	for _, c := range loadCases[versionCase](t, "guest-version.json") {
		data, err := json.Marshal(seenOf(&store.Version{Number: 2, Source: c.Source, FileCheck: c.FileCheck}))
		if err != nil {
			t.Fatal(err)
		}
		var told map[string]any
		err = json.Unmarshal(data, &told)
		if err != nil {
			t.Fatal(err)
		}
		delete(told, "number")
		delete(told, "createdAt")
		got := map[string]string{}
		for key, value := range told {
			got[key] = fmt.Sprint(value)
		}
		if !maps.Equal(got, c.Told) {
			t.Errorf("%s: told %v, want %v", c.Name, got, c.Told)
		}
	}
}

func TestAGuestsPhotoIsOfTheCopyAsTheSharedCasesSay(t *testing.T) {
	t.Parallel()
	type sourceCase struct {
		Name   string `json:"name"`
		Sent   string `json:"sent"`
		Copy   string `json:"copy"`
		Expect string `json:"expect"`
	}
	for _, c := range loadCases[sourceCase](t, "guest-photo-source.json") {
		photo := store.NewPhoto{Source: c.Sent}
		ofCopy(&photo, c.Copy)
		if photo.Source != c.Expect {
			t.Errorf("%s: %q, want %q", c.Name, photo.Source, c.Expect)
		}
	}
}

// A link must not learn from a change that there is an answer it isn't told of.
func TestTheAnswersAChangeNamesMatchTheSharedCases(t *testing.T) {
	t.Parallel()
	type answerCase struct {
		Name    string       `json:"name"`
		IsOwner bool         `json:"isOwner"`
		Thread  store.Thread `json:"thread"`
		Expect  []string     `json:"expect"`
	}
	for _, c := range loadCases[answerCase](t, "guest-answers.json") {
		shared, _ := sharedThread(&c.Thread, c.IsOwner)
		got := []string{}
		for _, change := range asGuest(shared.Comment, "g1", 1).Changes {
			got = append(got, change.Answer)
		}
		if !slices.Equal(got, c.Expect) {
			t.Errorf("%s: answers %q, want %q", c.Name, got, c.Expect)
		}
	}
}
