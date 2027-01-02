package server

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/overlay"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/plain"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/token"
	"github.com/souvikinator/fusen/web"
)

const (
	guestCookie    = "fusen_guest"
	guestCookieAge = 365 * 24 * 3600
)

func guestTopic(pageID string) string { return "guest:" + pageID }

func (s *Server) guestHandler() http.Handler {
	mux := http.NewServeMux()
	handle := func(pattern string, fn apiFunc) { mux.Handle(pattern, api(s.log, fn)) }
	mux.HandleFunc("GET /favicon.svg", overlay.Favicon)
	modules := overlay.ModuleOptions{AnyOrigin: true}
	mux.Handle("GET /_fusen/vendor/{file}", overlay.Modules("vendor", modules))
	mux.Handle("GET /_fusen/{file}", overlay.Modules("overlay", modules))
	mux.HandleFunc("GET /s/{token}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/s/"+url.PathEscape(r.PathValue("token"))+"/", http.StatusFound)
	})
	mux.HandleFunc("GET /s/{token}/{$}", s.guestPage)
	mux.HandleFunc("GET /s/{token}/content", s.guestContent)
	handle("GET /s/{token}/api", s.guestView)
	mux.HandleFunc("GET /s/{token}/api/socket", s.guestSocket)
	handle("POST /s/{token}/api/comments", s.guestComment)
	handle("DELETE /s/{token}/api/comments/{comment}", s.guestDelete)
	mux.HandleFunc("GET /s/{token}/api/readings/{reading}", s.guestReading)
	mux.HandleFunc("GET /s/{token}/api/photos/{photo}", s.guestPhoto)
	handle("PUT /s/{token}/api/comments/{comment}/photo", s.guestPutPhoto)
	return guestOnly(mux)
}

func isGuestAPI(path string) bool {
	_, call, _ := strings.Cut(strings.TrimPrefix(path, "/s/"), "/")
	return call == "api" || strings.HasPrefix(call, "api/")
}

func (s *Server) share(r *http.Request) (store.Share, error) {
	share, err := s.store.ShareByToken(r.PathValue("token"))
	if err != nil {
		return store.Share{}, err
	}
	if !onNetwork(share.Network, net.ParseIP(hostName(r.Host))) {
		return store.Share{}, errSharePaused
	}
	return share, nil
}

var errSharePaused = errorf(http.StatusGone, "this link was made on another network; ask whoever shared it for a new one")

func (s *Server) guestID(r *http.Request) string {
	cookie, err := r.Cookie(guestCookie)
	if err != nil {
		return ""
	}
	secret, signature, ok := strings.Cut(cookie.Value, ".")
	if !ok || len(secret) < 20 || !hmac.Equal([]byte(signature), []byte(s.signGuest(secret))) {
		return ""
	}
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:8])
}

func (s *Server) signGuest(secret string) string {
	mac := hmac.New(sha256.New, []byte("fusen guest cookie\x00"+s.key))
	mac.Write([]byte(secret))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)[:16])
}

func (s *Server) ensureGuestCookie(w http.ResponseWriter, r *http.Request) {
	if s.guestID(r) != "" {
		return
	}
	secret := token.New()
	http.SetCookie(w, &http.Cookie{
		Name:     guestCookie,
		Value:    secret + "." + s.signGuest(secret),
		Path:     "/s/",
		MaxAge:   guestCookieAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) guestPage(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		s.guestErrorPage(w, err)
		return
	}
	_, ok := s.store.LatestVersion(share.PageID)
	if !ok {
		s.guestErrorPage(w, store.ErrNoVersion)
		return
	}
	page, ok := s.store.Page(share.PageID)
	if !ok {
		s.guestErrorPage(w, store.ErrNoPage)
		return
	}
	s.ensureGuestCookie(w, r)
	writeShell(w, http.StatusOK, overlay.ShellHTML(s.guestShell(&page, "/s/"+r.PathValue("token"))), overlay.ShellPolicy("'self'"))
}

func (s *Server) guestShell(page *store.Page, base string) *overlay.Shell {
	return &overlay.Shell{
		PageID:      page.ID,
		API:         base + "/api",
		Role:        people.RoleGuest,
		Title:       page.Title,
		Frame:       base + "/content",
		FrameOrigin: "null",
		Sandbox:     overlay.SandboxGuest,
		Site:        s.site,
	}
}

func guestContentPolicy(shellOrigin string) string {
	return "sandbox " + overlay.SandboxGuest + "; frame-ancestors " + shellOrigin
}

func (s *Server) guestContent(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		s.guestErrorPage(w, err)
		return
	}
	version, ok := s.store.LatestVersion(share.PageID)
	if !ok {
		s.guestErrorPage(w, store.ErrNoVersion)
		return
	}
	page, err := readPageFile(s.store.VersionFile(version))
	if err != nil {
		s.guestErrorPage(w, err)
		return
	}
	shell := "http://" + r.Host
	shown, err := s.withGuestProbe(page, version.Source, share.PageID, shell)
	if err != nil {
		s.guestErrorPage(w, err)
		return
	}
	w.Header().Set("Content-Security-Policy", guestContentPolicy(shell))
	writeHTML(w, http.StatusOK, shown)
}

func (s *Server) guestErrorPage(w http.ResponseWriter, err error) {
	heading := "This link doesn't work"
	line := "Ask whoever shared it for a new one."
	switch {
	case errors.Is(err, store.ErrShareClosed):
		heading = "This link has expired"
	case errors.Is(err, errSharePaused):
		heading = "This link is paused"
	case isUnexpected(err):
		s.log.Error("guest page", "err", err)
		heading = "Something went wrong"
		line = "Try again in a minute."
	}
	writeHTML(w, statusOf(err), web.Notice(s.site, heading, line))
}

// guestComment is the only shape of a comment a guest receives. It lists the allowed fields
// instead of removing the owner-only ones, so a field added to store.Comment stays hidden until
// it is added here. Keep it equal to GUEST_FIELDS in web/worker/rules.js (test/rules/guest-fields.json).
type guestComment struct {
	ID         string              `json:"id"`
	PageID     string              `json:"pageId"`
	ParentID   store.Optional      `json:"parentId"`
	Author     store.Author        `json:"author"`
	Body       string              `json:"body"`
	Anchor     store.Anchor        `json:"anchor"`
	Status     store.CommentStatus `json:"status"`
	GuestName  string              `json:"guestName,omitempty"`
	Withdrawn  bool                `json:"withdrawn,omitempty"`
	CreatedAt  store.Time          `json:"createdAt"`
	ResolvedAt *store.Time         `json:"resolvedAt,omitempty"`
	Mine       bool                `json:"mine"`
	Photo      *store.Photo        `json:"photo,omitempty"`
	Changes    []guestChange       `json:"changes,omitempty"`
}

// guestChange is a change of a thread as a guest receives it.
type guestChange struct {
	Photo     store.Photo `json:"photo"`
	Answer    string      `json:"answer,omitempty"`
	CreatedAt store.Time  `json:"createdAt"`
}

// changesOn are the changes a link to the copy of this number is told of: one ahead of it shows what it doesn't have.
func changesOn(changes []store.Change, copyNumber int) []guestChange {
	var told []guestChange
	for _, change := range changes {
		if change.AheadOf == 0 || change.AheadOf < copyNumber {
			told = append(told, guestChange{Photo: change.Photo, Answer: change.Answer, CreatedAt: change.CreatedAt})
		}
	}
	return told
}

type guestThread struct {
	guestComment

	Replies []guestComment `json:"replies"`
}

// asGuest is comment as viewer gets it on a link to the copy of this number.
func asGuest(comment store.Comment, viewer string, copyNumber int) guestComment {
	status := store.CommentPosted
	if comment.Status == store.CommentResolved {
		status = store.CommentResolved
	}
	return guestComment{
		ID:         comment.ID,
		PageID:     comment.PageID,
		ParentID:   comment.ParentID,
		Author:     comment.Author,
		Body:       comment.Body,
		Anchor:     comment.Anchor,
		Status:     status,
		GuestName:  comment.GuestName,
		Withdrawn:  comment.Withdrawn,
		CreatedAt:  comment.CreatedAt,
		ResolvedAt: comment.ResolvedAt,
		Mine:       viewer != "" && comment.GuestID == viewer,
		Photo:      comment.Photo,
		Changes:    changesOn(comment.Changes, copyNumber),
	}
}

// withoutUntold are the changes with no name of an answer that the replies don't have. The change itself is on the
// page for all to see.
func withoutUntold(changes []store.Change, replies []store.Comment) []store.Change {
	told := slices.Clone(changes)
	for i := range told {
		isTold := slices.ContainsFunc(replies, func(reply store.Comment) bool { return reply.ID == told[i].Answer })
		if !isTold {
			told[i].Answer = ""
		}
	}
	return told
}

// sharedThread is what of a thread may leave the laptop, for a link on the wifi or for the Worker: nothing of one that
// is not published yet. withPrivate is for the owner's phone.
func sharedThread(thread *store.Thread, withPrivate bool) (store.Thread, bool) {
	if thread.IsHeld || (!withPrivate && thread.Private) {
		return store.Thread{}, false
	}
	public := store.Thread{Comment: forPublic(thread.Comment), Replies: []store.Comment{}}
	for i := range thread.Replies {
		if withPrivate || (!thread.Replies[i].Private && !thread.Private) {
			public.Replies = append(public.Replies, forPublic(thread.Replies[i]))
		}
	}
	if !withPrivate {
		public.Changes = withoutUntold(public.Changes, public.Replies)
	}
	// A deleted root with nothing public under it stays hidden, so guests cannot infer private replies.
	return public, withPrivate || !thread.Withdrawn || len(public.Replies) > 0
}

func (s *Server) sharedThreads(pageID string, withPrivate bool) []store.Thread {
	threads := []store.Thread{}
	for _, thread := range s.store.Threads(pageID) {
		public, ok := sharedThread(&thread, withPrivate)
		if ok {
			threads = append(threads, public)
		}
	}
	return threads
}

// A seenVersion is what a link is told of the copy it shows. Source and FileCheck are what a tab needs to tell whether
// its reading is the file's.
type seenVersion struct {
	Number    int        `json:"number"`
	CreatedAt store.Time `json:"createdAt"`
	Source    string     `json:"source,omitempty"`
	FileCheck string     `json:"fileCheck,omitempty"`
}

func seenOf(version *store.Version) seenVersion {
	return seenVersion{
		Number: version.Number, CreatedAt: version.CreatedAt, Source: version.Source, FileCheck: version.FileCheck,
	}
}

func forPublic(comment store.Comment) store.Comment {
	comment.HandoffID, comment.HandedAt = "", nil
	// Nobody on a link is told the state an answer was written on, so no tab there takes its photo.
	comment.Source = ""
	return comment
}

func (s *Server) guestThreads(pageID, viewer string, copyNumber int) []guestThread {
	public := s.sharedThreads(pageID, false)
	threads := make([]guestThread, 0, len(public))
	for _, thread := range public {
		view := guestThread{
			guestComment: asGuest(thread.Comment, viewer, copyNumber), Replies: make([]guestComment, 0, len(thread.Replies)),
		}
		for _, reply := range thread.Replies {
			view.Replies = append(view.Replies, asGuest(reply, viewer, copyNumber))
		}
		threads = append(threads, view)
	}
	return threads
}

func (s *Server) guestView(r *http.Request) (any, error) {
	share, err := s.share(r)
	if err != nil {
		return nil, err
	}
	page, ok := s.store.Page(share.PageID)
	if !ok {
		return nil, store.ErrNoPage
	}
	version, ok := s.store.LatestVersion(page.ID)
	if !ok {
		return nil, store.ErrNoVersion
	}
	viewer := s.guestID(r)
	return map[string]any{
		pageKey:    map[string]any{"id": page.ID, "title": page.Title},
		"threads":  s.guestThreads(page.ID, viewer, version.Number),
		"places":   s.guestPlaces(page.ID),
		"people":   s.peopleSeen(page.ID, people.KeyOf(viewer)),
		"agent":    agentView{State: sessions.Offline},
		versionKey: seenOf(&version),
	}, nil
}

func (s *Server) guestSocket(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	limits, err := s.pageLimits()
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	entry := &door{guest: s.guestID(r), limits: limits}
	s.hub.stream(w, r, seat{topic: guestTopic(share.PageID), who: s.wifiGuest(r), door: entry}, func(tab *subscriber) { s.peopleChanged(share.PageID, tab) })
}

type guestCommentRequest struct {
	commentRequest

	Name string `json:"name"`
}

func (s *Server) guestWriter(r *http.Request) (store.Share, string, error) {
	share, err := s.share(r)
	if err != nil {
		return store.Share{}, "", err
	}
	viewer := s.guestID(r)
	if viewer == "" {
		return store.Share{}, "", errorf(http.StatusForbidden, "reload the page to comment")
	}
	return share, viewer, nil
}

func (s *Server) charge(pageID, viewer string, limits config.Limits) error {
	if !s.limiter.allow(time.Now(), writeBuckets(pageID, viewer, limits)...) {
		return errorf(http.StatusTooManyRequests, "too many comments at once; wait a minute")
	}
	return nil
}

var errGuestAsk = errorf(http.StatusForbidden, "only the owner asks the agent")

var errOtherCopy = errorf(http.StatusConflict, "the page was updated; click the part again to comment on it")

// mayPlaceOnCopy refuses a place that a link's tab took on another state of the page than its copy has: the tab was
// still showing an older copy. A copy that names no state can't tell.
func mayPlaceOnCopy(place *store.NewPlace, copySource string) error {
	if place != nil && copySource != "" && place.Source != copySource {
		return errOtherCopy
	}
	return nil
}

// guestPlace is the place that came with a guest's new comment, ready to keep.
func (s *Server) guestPlace(pageID string, req *commentRequest) (*store.NewPlace, error) {
	sent, err := s.placeOn(pageID, req)
	if err != nil {
		return nil, err
	}
	latest, _ := s.store.LatestVersion(pageID)
	return sent, mayPlaceOnCopy(sent, latest.Source)
}

func (s *Server) guestComment(r *http.Request) (any, error) {
	var req guestCommentRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	if req.Ask || req.Private {
		return nil, errGuestAsk
	}
	share, viewer, err := s.guestWriter(r)
	if err != nil {
		return nil, err
	}
	text, err := guestText(req.Body)
	if err != nil {
		return nil, err
	}
	anchor, err := guestAnchor(req.Anchor)
	if err != nil {
		return nil, err
	}
	sent, err := s.guestPlace(share.PageID, &req.commentRequest)
	if err != nil {
		return nil, err
	}
	limits, err := s.pageLimits()
	if err != nil {
		return nil, err
	}
	err = s.mayGuestComment(place{pageID: share.PageID, parentID: req.ParentID, guestID: viewer}, limits, s.isHidden)
	if err != nil {
		return nil, err
	}
	err = s.charge(share.PageID, viewer, limits)
	if err != nil {
		return nil, err
	}
	comment, err := s.store.AddComment(share.PageID, store.NewComment{
		Body: text, Anchor: anchor, ParentID: req.ParentID,
		Author: store.AuthorGuest, GuestName: guestName(req.Name), GuestID: viewer, Place: sent,
	})
	if err != nil {
		return nil, err
	}
	// A comment made through a link is never ahead of the copy.
	return map[string]any{commentKey: asGuest(comment, viewer, 0)}, nil
}

type place struct {
	pageID   string
	parentID string
	guestID  string
}

func (s *Server) mayGuestComment(at place, limits config.Limits, hidden func(*store.Comment) bool) error {
	all, own := s.countGuestComments(at.pageID, at.guestID)
	told, err := json.Marshal(s.workerLists(at.pageID, s.store.CopyPlaces(at.pageID)))
	if err != nil {
		return fmt.Errorf("size of the comments on %s: %w", at.pageID, err)
	}
	if all >= limits.CommentsPerPage || len(told) >= web.Limits().PageKilobytes*1024 {
		return errorf(http.StatusTooManyRequests, "this page has too many comments to take more")
	}
	if own >= limits.CommentsPerGuest {
		return errorf(http.StatusTooManyRequests, "you have too many comments on this page to add more")
	}
	if at.parentID != "" {
		parent, ok := s.store.Comment(at.parentID)
		if !ok || parent.PageID != at.pageID || hidden(&parent) {
			return store.ErrNoComment
		}
	}
	return nil
}

func (s *Server) isPrivate(comment *store.Comment) bool {
	root, ok := s.store.Comment(string(comment.ParentID))
	if !ok {
		root = *comment
	}
	return comment.Private || root.Private
}

func (s *Server) isHidden(comment *store.Comment) bool {
	rootID := comment.ID
	if comment.IsReply() {
		rootID = string(comment.ParentID)
	}
	thread, ok := s.store.Thread(rootID)
	if !ok {
		return true
	}
	public, ok := sharedThread(&thread, false)
	if !ok {
		return true
	}
	return !slices.ContainsFunc(public.Replies, func(reply store.Comment) bool { return reply.ID == comment.ID }) &&
		public.ID != comment.ID
}

func (s *Server) countGuestComments(pageID, guestID string) (all, own int) {
	for _, thread := range s.store.Threads(pageID) {
		for _, comment := range thread.Messages() {
			if comment.Author != store.AuthorGuest {
				continue
			}
			all++
			if comment.GuestID == guestID {
				own++
			}
		}
	}
	return all, own
}

func (s *Server) pageLimits() (config.Limits, error) {
	settings, err := s.cfg.LoadSettings()
	if err != nil {
		return config.Limits{}, err
	}
	return settings.PageLimits(), nil
}

func (s *Server) guestOwnComment(r *http.Request, share *store.Share) (store.Comment, error) {
	comment, ok := s.store.Comment(r.PathValue("comment"))
	if !ok || comment.PageID != share.PageID || s.isHidden(&comment) {
		return store.Comment{}, store.ErrNoComment
	}
	return comment, nil
}

func (s *Server) guestDelete(r *http.Request) (any, error) {
	share, viewer, err := s.guestWriter(r)
	if err != nil {
		return nil, err
	}
	comment, err := s.guestOwnComment(r, &share)
	if err != nil {
		return nil, err
	}
	limits, err := s.pageLimits()
	if err != nil {
		return nil, err
	}
	err = s.charge(share.PageID, viewer, limits)
	if err != nil {
		return nil, err
	}
	err = s.store.DeleteCommentBy(share.PageID, viewer, comment.ID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"deleted": true}, nil
}

// Guest rules here must match web/worker/rules.js; shared cases live in test/rules/guest-*.json.
func guestText(body string) (string, error) { return commentText(body, web.Limits().CommentRunes) }

func guestName(name string) string {
	clean := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, name)
	clean = strings.Join(strings.FieldsFunc(clean, plain.IsSpace), " ")
	runes := []rune(clean)
	maxRunes := web.Limits().GuestNameRunes
	if len(runes) > maxRunes {
		clean = string(runes[:maxRunes])
	}
	if clean == "" || isTakenName(clean) {
		return "Guest"
	}
	return clean
}

func isTakenName(name string) bool {
	seen := strings.Map(func(r rune) rune {
		if plain.IsInvisible(r) {
			return -1
		}
		return r
	}, name)
	return slices.Contains(web.Limits().TakenNames, strings.ToLower(strings.TrimSpace(seen)))
}
