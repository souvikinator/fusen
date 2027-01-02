package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/overlay"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
)

const (
	defaultWait = 5 * time.Minute
	maxWait     = 24 * time.Hour
)

func (s *Server) ownerHandler() http.Handler {
	mux := http.NewServeMux()
	handle := func(pattern string, fn apiFunc) { mux.Handle(pattern, api(s.log, fn)) }
	byKey := func(pattern string, handler http.Handler) { mux.Handle(pattern, s.keyOnly(handler)) }

	mux.HandleFunc("GET /{$}", s.serveHome)
	handle("GET /health", s.health)
	mux.HandleFunc("GET /favicon.svg", overlay.Favicon)
	mux.Handle("GET /_fusen/vendor/{file}", overlay.Modules("vendor", overlay.ModuleOptions{}))
	mux.Handle("GET /_fusen/{file}", overlay.Modules("overlay", overlay.ModuleOptions{}))
	mux.HandleFunc("GET /p/{page}", s.redirectToPage)
	mux.HandleFunc("GET /p/{page}/{$}", s.servePage)

	handle("GET /api/overview", s.overview)
	mux.HandleFunc("POST /api/update", s.startUpdate)
	handle("GET /api/pages/{page}", s.getPage)
	mux.HandleFunc("GET /api/pages/{page}/socket", s.pageSocket)
	mux.HandleFunc("GET /api/pages/{page}/download", s.download)
	handle("POST /api/pages/{page}/comments", s.addComment)
	handle("PUT /api/pages/{page}/places", s.putPlaces)
	mux.HandleFunc("GET /api/pages/{page}/readings/{reading}", s.serveReading)
	mux.HandleFunc("GET /api/pages/{page}/sources/{source}", s.serveSource)
	handle("PUT /api/pages/{page}/comments/{comment}/photo", s.putPhoto)
	handle("POST /api/pages/{page}/comments/{comment}/changes", s.postChange)
	mux.HandleFunc("GET /api/pages/{page}/photos/{photo}", s.servePhoto)
	handle("DELETE /api/pages/{page}", s.removePage)
	handle("DELETE /api/pages/{page}/comments/{comment}", s.deleteComment)
	handle("POST /api/pages/{page}/comments/{comment}/resolve", s.commentAction("resolve"))
	handle("POST /api/pages/{page}/comments/{comment}/reopen", s.commentAction("reopen"))
	handle("POST /api/pages/{page}/comments/{comment}/public", s.commentAction("public"))
	handle("POST /api/pages/{page}/comments/{comment}/ask-again", s.commentAction("ask-again"))

	byKey("POST /api/pages", api(s.log, s.openPage))
	byKey("POST /api/comments/{comment}/reply", api(s.log, s.reply))
	byKey("GET /api/pending", api(s.log, s.pending))
	byKey("GET /api/wait", http.HandlerFunc(s.wait))
	byKey("POST /api/turn-started", api(s.log, s.turnStarted))
	byKey("POST /api/turn-ended", api(s.log, s.turnEnded))
	byKey("POST /api/session-ended", api(s.log, s.sessionEnded))
	byKey("POST /api/handoffs/{handoff}/confirm", api(s.log, s.confirmHandoff))
	byKey("POST /api/handoffs/{handoff}/release", api(s.log, s.releaseHandoff))
	byKey("POST /api/stop", api(s.log, s.stop))

	s.handlePublishing(mux)
	return ownerOnly(mux)
}

func (s *Server) health(*http.Request) (any, error) {
	return map[string]any{"pid": os.Getpid(), versionKey: s.version}, nil
}

func (s *Server) stop(r *http.Request) (any, error) {
	var req struct {
		Updating bool `json:"updating"`
	}
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	s.stopRequests.Do(func() {
		s.isUpdating = req.Updating
		close(s.stopping)
	})
	return map[string]any{"stopping": true}, nil
}

func (s *Server) pageOr404(r *http.Request) (store.Page, error) {
	page, ok := s.store.Page(r.PathValue("page"))
	if !ok {
		return store.Page{}, store.ErrNoPage
	}
	return page, nil
}

type agentView struct {
	Name  store.Optional `json:"name"`
	Label store.Optional `json:"label"`
	State sessions.State `json:"state"`
}

func (s *Server) agentOf(page *store.Page) agentView {
	status := s.sessions.Of(string(page.Session))
	name := status.Agent
	if name == "" {
		name = string(page.Agent)
	}
	return agentView{
		Name:  store.Optional(name),
		Label: store.Optional(agents.Label(name)),
		State: status.State,
	}
}

type pageView struct {
	handoff.PageThreads

	People []people.Person        `json:"people"`
	Agent  agentView              `json:"agent"`
	Places map[string]store.Place `json:"places"`
	// Published is the state of the page's source that its published copy was made of.
	Published string `json:"published,omitempty"`
}

func (s *Server) getPage(r *http.Request) (any, error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	latest, _ := s.store.LatestVersion(page.ID)
	return pageView{
		Page: page, URL: s.pageURL(page.ID), Threads: s.store.Threads(page.ID),
		People: s.peopleSeen(page.ID, people.OwnerKey), Agent: s.agentOf(&page), Places: s.store.Places(page.ID),
		Published: latest.Source,
	}, nil
}

// An Overview is what /api/overview answers: every page, and what fusen knows about updates.
type Overview struct {
	Pages  []PageSummary  `json:"pages"`
	Update map[string]any `json:"update"`
}

// A PageSummary is a page in the overview.
type PageSummary struct {
	ID       string         `json:"id"`
	Title    string         `json:"title"`
	File     string         `json:"file"`
	Folder   string         `json:"folder"`
	Session  store.Optional `json:"session"`
	URL      string         `json:"url"`
	ActiveAt store.Time     `json:"activeAt"`
	Live     []string       `json:"live"`
	Open     int            `json:"open"`
	// Unanswered counts the threads that say No answer, which the owner may ask again.
	Unanswered int `json:"unanswered"`
	// Waiting counts the threads with an ask that waits to go to the agent.
	Waiting     int          `json:"waiting"`
	OpenThreads []ThreadLine `json:"openThreads"`
	Heard       []heard      `json:"heard"`
	Agent       PageAgent    `json:"agent"`
}

// PageAgent is the agent of a page in the overview.
type PageAgent struct {
	Label store.Optional `json:"label"`
	State sessions.State `json:"state"`
}

type heard struct {
	ID string     `json:"id"`
	At store.Time `json:"at"`
}

// A ThreadLine is an open thread of a page in the overview.
type ThreadLine struct {
	ID        string              `json:"id"`
	Status    store.CommentStatus `json:"status"`
	Author    store.Author        `json:"author"`
	Body      string              `json:"body"`
	Withdrawn bool                `json:"withdrawn,omitempty"`
	Answered  bool                `json:"answered,omitempty"`
}

func (s *Server) summaries() []PageSummary {
	pages := s.store.Pages()
	out := make([]PageSummary, 0, len(pages))
	for i := range pages {
		out = append(out, s.summaryOf(&pages[i]))
	}
	return out
}

func (s *Server) summaryOf(page *store.Page) PageSummary {
	item := PageSummary{
		ID: page.ID, Title: page.Title, File: page.File, Folder: homeShortened(page.Cwd),
		Session: page.Session, URL: pagePath(page.ID), ActiveAt: page.UpdatedAt,
		Live: s.publishing.live(page.ID), OpenThreads: []ThreadLine{}, Heard: []heard{},
	}
	for _, thread := range s.store.Threads(page.ID) {
		item.count(&thread)
	}
	agent := s.agentOf(page)
	item.Agent.Label = agent.Label
	if item.Agent.Label == "" {
		item.Agent.Label = agent.Name
	}
	item.Agent.State = agent.State
	return item
}

// count adds a thread to its page's summary: whether it is open or says No answer, when it was last written in, and
// when someone other than the owner last wrote.
func (item *PageSummary) count(thread *store.Thread) {
	if thread.Unanswered() {
		item.Unanswered++
	}
	if thread.Waiting() {
		item.Waiting++
	}
	if thread.Status != store.CommentResolved {
		item.Open++
		line := ThreadLine{
			ID: thread.ID, Status: thread.Status, Author: thread.Author, Body: thread.Body,
			Withdrawn: thread.Withdrawn, Answered: thread.Answered(),
		}
		item.OpenThreads = append(item.OpenThreads, line)
	}
	latest, others := threadTimes(thread)
	if latest.After(item.ActiveAt.Time) {
		item.ActiveAt = latest
	}
	if !others.IsZero() {
		item.Heard = append(item.Heard, heard{ID: thread.ID, At: others})
	}
}

func threadTimes(thread *store.Thread) (latest, others store.Time) {
	for _, message := range thread.Messages() {
		if message.CreatedAt.After(latest.Time) {
			latest = message.CreatedAt
		}
		if message.Author != store.AuthorUser && !message.Withdrawn && message.CreatedAt.After(others.Time) {
			others = message.CreatedAt
		}
	}
	return latest, others
}

func homeShortened(folder string) string {
	home, err := os.UserHomeDir()
	if err != nil {
		return folder
	}
	relative, err := filepath.Rel(home, folder)
	if err != nil || !filepath.IsLocal(relative) {
		return folder
	}
	if relative == "." {
		return "~"
	}
	return "~" + string(filepath.Separator) + relative
}

func (s *Server) overview(*http.Request) (any, error) {
	return Overview{Pages: s.summaries(), Update: s.updates.view()}, nil
}

func (s *Server) openPage(r *http.Request) (any, error) {
	var req store.OpenRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	if req.File == "" || !filepath.IsAbs(req.File) {
		return nil, errorf(http.StatusBadRequest, "file must be an absolute path")
	}
	req.File = filepath.Clean(req.File)
	info, err := os.Stat(req.File)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errorf(http.StatusBadRequest, "no such file: %s", req.File)
	}
	page, err := s.store.OpenPage(req)
	if err != nil {
		return nil, err
	}
	s.refreshWatch(page.ID)
	return map[string]any{pageKey: page, "url": s.pageURL(page.ID), "viewers": s.hub.viewers(page.ID)}, nil
}

type commentRequest struct {
	Body     string          `json:"body"`
	Anchor   json.RawMessage `json:"anchor"`
	ParentID string          `json:"parentId"`
	Ask      bool            `json:"ask"`
	Private  bool            `json:"private"`
	Place    *placeRequest   `json:"place"`
	Reading  json.RawMessage `json:"reading"`
	// Source is the state of the page's source the author's tab showed as it posted.
	Source string `json:"source"`
}

var errPrivatePost = errorf(http.StatusBadRequest, "only questions for the agent can be private")

func (s *Server) addComment(r *http.Request) (any, error) {
	var req commentRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	if req.Private && !req.Ask {
		return nil, errPrivatePost
	}
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	text, err := commentText(req.Body, maxCommentRunes)
	if err != nil {
		return nil, err
	}
	place, err := s.placeOn(page.ID, &req)
	if err != nil {
		return nil, err
	}
	comment, err := s.store.AddComment(page.ID, store.NewComment{
		Body: text, Anchor: nullIfEmpty(req.Anchor), ParentID: req.ParentID, Author: store.AuthorUser,
		Ask: req.Ask, Private: req.Private, Place: place, Shown: req.Source,
	})
	if errors.Is(err, store.ErrNoSource) {
		return nil, errOtherSource
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{commentKey: comment}, nil
}

func nullIfEmpty(raw json.RawMessage) store.Anchor {
	if isAbsent(raw) {
		return nil
	}
	return raw
}

var errNoCommentToReplyTo = errorf(http.StatusNotFound,
	"No such comment. It may have been deleted on the page, so there's nothing to reply to.")

var errReplyWithoutSession = errorf(http.StatusBadRequest,
	"No agent session ran this command, so the reply wasn't posted. Reply from the agent session that opened the page.")

var errReplyFromOtherSession = errorf(http.StatusForbidden,
	"This session didn't open this thread's page, so the reply wasn't posted. Only the session that last opened a page replies on it.")

func (s *Server) reply(r *http.Request) (any, error) {
	var req commentRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	session := r.URL.Query().Get("session")
	if session == "" {
		return nil, errReplyWithoutSession
	}
	parent, ok := s.store.Comment(r.PathValue("comment"))
	if !ok {
		return nil, errNoCommentToReplyTo
	}
	page, ok := s.store.Page(parent.PageID)
	if !ok || string(page.Session) != session {
		return nil, errReplyFromOtherSession
	}
	text, err := commentText(req.Body, maxCommentRunes)
	if err != nil {
		return nil, err
	}
	comment, err := s.store.AddComment(parent.PageID, store.NewComment{
		Body: text, ParentID: parent.ID, Author: store.AuthorAgent, Source: s.sourceNow(&page),
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{commentKey: comment}, nil
}

// sourceNow is the state of the page's source as an answer finds it. An answer on a page that can't be read is kept
// all the same: it only gets no photo.
func (s *Server) sourceNow(page *store.Page) string {
	_, source, err := readSource(page.File)
	if err != nil {
		s.log.Warn("read the page an answer is about", "page", page.ID, "err", err)
		return ""
	}
	return source
}

var commentActions = map[string]func(s *store.Store, pageID, id string) (store.Comment, error){
	"resolve":   (*store.Store).Resolve,
	"reopen":    (*store.Store).Reopen,
	"public":    (*store.Store).Reveal,
	"ask-again": (*store.Store).AskAgain,
	"delete":    removeComment,
}

func removeComment(s *store.Store, pageID, id string) (store.Comment, error) {
	comment, ok := s.Comment(id)
	if !ok {
		return store.Comment{}, store.ErrNoComment
	}
	return comment, s.DeleteComment(pageID, id)
}

func (s *Server) commentAction(name string) apiFunc {
	act := commentActions[name]
	return func(r *http.Request) (any, error) {
		done, err := act(s.store, r.PathValue("page"), r.PathValue("comment"))
		if err != nil {
			return nil, err
		}
		return map[string]any{commentKey: done}, nil
	}
}

func (s *Server) deleteComment(r *http.Request) (any, error) {
	err := s.store.DeleteComment(r.PathValue("page"), r.PathValue("comment"))
	if err != nil {
		return nil, err
	}
	return map[string]any{"deleted": true}, nil
}

func (s *Server) removePage(r *http.Request) (any, error) {
	id := r.PathValue("page")
	err := s.store.RemovePage(id)
	if err != nil {
		return nil, err
	}
	s.watcher.Forget(id)
	s.sharesChanged(id)
	return map[string]any{"removed": id}, nil
}

// refreshWatch polls a page's files while someone views it. The watcher keeps the list of files the page loaded
// between views.
func (s *Server) refreshWatch(pageID string) {
	page, ok := s.store.Page(pageID)
	if !ok || s.hub.viewers(pageID) == 0 {
		s.watcher.Stop(pageID)
		return
	}
	s.watcher.Start(page.ID, page.File)
}

var errNoSession = errorf(http.StatusBadRequest, "a session is required")

func handoffQuery(r *http.Request) (handoff.Query, error) {
	query := r.URL.Query()
	session := query.Get("session")
	if session == "" {
		return handoff.Query{}, errNoSession
	}
	owner, err := strconv.Atoi(query.Get("owner"))
	if err != nil || owner < 0 {
		owner = 0
	}
	return handoff.Query{Session: session, Agent: query.Get("agent"), Owner: owner, Turn: query.Get("turn"), Queued: query.Get("queued") == "true"}, nil
}

func (s *Server) confirmHandoff(r *http.Request) (any, error) {
	count, err := s.handoff.Confirm(r.PathValue("handoff"))
	if err != nil {
		return nil, err
	}
	return map[string]any{"delivered": count}, nil
}

func (s *Server) releaseHandoff(r *http.Request) (any, error) {
	count, err := s.handoff.Release(r.PathValue("handoff"))
	if err != nil {
		return nil, err
	}
	return map[string]any{"released": count}, nil
}

func (s *Server) turnStarted(r *http.Request) (any, error) {
	query, err := handoffQuery(r)
	if err != nil {
		return nil, err
	}
	err = s.sessions.TurnStarted(query.Process(), query.Turn)
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

func (s *Server) turnEnded(r *http.Request) (any, error) {
	query, err := handoffQuery(r)
	if err != nil {
		return nil, err
	}
	err = s.sessions.TurnEnded(query.Process(), query.Turn)
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

func (s *Server) sessionEnded(r *http.Request) (any, error) {
	query, err := handoffQuery(r)
	if err != nil {
		return nil, err
	}
	err = s.sessions.Left(query.Process(), query.Turn)
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

func (s *Server) pending(r *http.Request) (any, error) {
	query, err := handoffQuery(r)
	if err != nil {
		return nil, err
	}
	return s.handoff.Pull(query)
}

func (s *Server) wait(w http.ResponseWriter, r *http.Request) {
	query, err := handoffQuery(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	timeout := defaultWait
	text := r.URL.Query().Get("timeout")
	if text != "" {
		seconds, parseErr := strconv.ParseFloat(text, 64)
		if parseErr != nil || seconds <= 0 {
			fail(s.log, w, r, errorf(http.StatusBadRequest, "timeout must be a positive number of seconds"))
			return
		}
		timeout = min(time.Duration(seconds*float64(time.Second)), maxWait)
	}
	result, err := s.handoff.Wait(r.Context(), query, timeout)
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) pageSocket(w http.ResponseWriter, r *http.Request) {
	page, err := s.pageOr404(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	s.hub.stream(w, r, seat{topic: page.ID, who: people.Owner(people.AtLaptop)}, func(tab *subscriber) {
		s.refreshWatch(page.ID)
		s.peopleChanged(page.ID, tab)
	})
}

func (s *Server) redirectToPage(w http.ResponseWriter, r *http.Request) {
	page, err := s.pageOr404(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	http.Redirect(w, r, pagePath(page.ID), http.StatusFound)
}

func (s *Server) servePage(w http.ResponseWriter, r *http.Request) {
	page, ok := s.store.Page(r.PathValue("page"))
	if !ok {
		serveNoPage(w)
		return
	}
	content := s.contentBase(r)
	shell := &overlay.Shell{
		PageID:      page.ID,
		API:         "/api/pages/" + page.ID,
		Role:        people.RoleOwner,
		Title:       page.Title,
		Frame:       content + "/c/" + page.ContentKey + "/",
		FrameOrigin: content,
		Sandbox:     overlay.SandboxOwner,
		Site:        s.site,
	}
	writeShell(w, http.StatusOK, overlay.ShellHTML(shell), overlay.ShellPolicy(content))
}

// download gives the page as one file that works anywhere: the copy publishing makes, for the checksum the Share
// panel showed and checked for secrets.
func (s *Server) download(w http.ResponseWriter, r *http.Request) {
	page, err := s.pageOr404(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	frozen, err := buildSnapshot(&page)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	if r.URL.Query().Get("checksum") != frozen.Checksum {
		fail(s.log, w, r, errStale)
		return
	}
	w.Header().Set("Content-Disposition", attachment(filepath.Base(page.File)))
	writeHTML(w, http.StatusOK, frozen.HTML)
}
