package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/souvikinator/fusen/internal/plain"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

const (
	maxBodyBytes    = 2 << 20
	maxCommentRunes = 20_000
)

const (
	pageKey    = "page"
	commentKey = "comment"
	versionKey = "version"
)

// codeStale marks the one refusal the Share panel handles itself: the page changed after the panel showed what goes
// out. Every other refusal shows its message.
const codeStale = "stale"

// codeSource marks the refusal of a place that names a file fusen can't keep: the tab then sends the reading instead.
const codeSource = "source"

type httpError struct {
	status  int
	code    string
	message string
}

var errStale = &httpError{
	status: http.StatusConflict, code: codeStale, message: "the page changed since you looked; check what goes out again",
}

var errOtherSource = &httpError{
	status: http.StatusConflict, code: codeSource, message: "the page is in another state now",
}

// refusal is the body of every error answer; code is set only on refusals the panel tells apart.
type refusal struct {
	Error string `json:"error"`
	Code  string `json:"code,omitempty"`
}

func (e *httpError) Error() string { return e.message }

func errorf(status int, format string, args ...any) error {
	return &httpError{status: status, message: fmt.Sprintf(format, args...)}
}

func badGateway(err error) error { return errorf(http.StatusBadGateway, "%v", err) }

func statusOf(err error) int {
	var withStatus *httpError
	switch {
	case errors.As(err, &withStatus):
		return withStatus.status
	case errors.Is(err, store.ErrNoPage), errors.Is(err, store.ErrNoComment), errors.Is(err, store.ErrNoShare), errors.Is(err, store.ErrNoReading), errors.Is(err, store.ErrNoSource), errors.Is(err, store.ErrNoPhoto):
		return http.StatusNotFound
	case errors.Is(err, store.ErrBadParent), errors.Is(err, store.ErrPlaceOnReply), errors.Is(err, store.ErrNoPhotoHere):
		return http.StatusBadRequest
	case errors.Is(err, store.ErrNotYours), errors.Is(err, store.ErrNotAsker):
		return http.StatusForbidden
	case errors.Is(err, store.ErrWithdrawn), errors.Is(err, store.ErrNoVersion),
		errors.Is(err, store.ErrOnline), errors.Is(err, store.ErrCommentExists), errors.Is(err, store.ErrNotUnanswered):
		return http.StatusConflict
	case errors.Is(err, store.ErrShareClosed):
		return http.StatusGone
	default:
		return http.StatusInternalServerError
	}
}

func codeOf(err error) string {
	withStatus, ok := errors.AsType[*httpError](err)
	if ok {
		return withStatus.code
	}
	return ""
}

func isUnexpected(err error) bool { return statusOf(err) == http.StatusInternalServerError }

// messageOf is what people read about err. An unexpected one stays in the log, where whoever calls this puts it.
func messageOf(err error) string {
	if isUnexpected(err) {
		return "internal error; see the fusen log"
	}
	return err.Error()
}

func fail(log *slog.Logger, w http.ResponseWriter, r *http.Request, err error) {
	if isUnexpected(err) {
		log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	}
	writeJSON(w, statusOf(err), refusal{Error: messageOf(err), Code: codeOf(err)})
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, refusal{Error: message})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	data, err := json.Marshal(body)
	if err != nil {
		status = http.StatusInternalServerError
		data = []byte(`{"error":"could not encode the response"}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func writeHTML(w http.ResponseWriter, status int, html []byte) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(html)
}

func smallPage(style, body string) []byte {
	return []byte(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
		`<title>fusen</title><link rel="icon" href="/favicon.svg"><style>` + web.Palette() +
		`body{font:16px/1.5 system-ui;background:var(--card);color:var(--ink)}` + style + `</style>` + body)
}

func writeShell(w http.ResponseWriter, status int, body []byte, policy string) {
	w.Header().Set("Content-Security-Policy", policy)
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	writeHTML(w, status, body)
}

type apiFunc func(r *http.Request) (any, error)

func api(log *slog.Logger, fn apiFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		result, err := fn(r)
		if err != nil {
			fail(log, w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
	}
}

func decode(r *http.Request, v any) error {
	body := http.MaxBytesReader(nil, r.Body, maxBodyBytes)
	err := json.NewDecoder(body).Decode(v)
	var tooBig *http.MaxBytesError
	switch {
	case err == nil, errors.Is(err, io.EOF):
		return nil
	case errors.As(err, &tooBig):
		return errorf(http.StatusRequestEntityTooLarge, "body too large")
	default:
		return errorf(http.StatusBadRequest, "invalid json")
	}
}

func commentText(body string, maxRunes int) (string, error) {
	text := strings.TrimFunc(body, plain.IsSpace)
	switch {
	case text == "":
		return "", errorf(http.StatusBadRequest, "body is required")
	case len([]rune(text)) > maxRunes:
		return "", errorf(http.StatusRequestEntityTooLarge, "comment is too long")
	default:
		return text, nil
	}
}
