package server

import (
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/souvikinator/fusen/internal/address"
	"github.com/souvikinator/fusen/internal/overlay"
	"github.com/souvikinator/fusen/internal/snapshot"
	"github.com/souvikinator/fusen/internal/store"
)

func (s *Server) contentHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /favicon.svg", overlay.Favicon)
	modules := overlay.ModuleOptions{ProbeOnly: true}
	mux.Handle("GET /_fusen/vendor/{file}", overlay.Modules("vendor", modules))
	mux.Handle("GET /_fusen/{file}", overlay.Modules("overlay", modules))
	mux.HandleFunc("GET /c/{key}/{rest...}", s.serveContent)
	return contentOnly(s.ownerOrigins(), mux)
}

func (s *Server) ownerOrigins() []string {
	return []string{
		s.cfg.OwnerBase(),
		fmt.Sprintf("http://localhost:%d", s.cfg.Port),
		address.Base(s.cfg.Port),
	}
}

// contentOnly serves read-only content to this machine. Only the framers and the content address itself may frame it:
// the second lets a page show its own folder's files in an iframe, which it could open anyway.
func contentOnly(framers []string, next http.Handler) http.Handler {
	ancestors := "frame-ancestors 'self' " + strings.Join(framers, " ")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		switch {
		case !isLoopbackAddr(r.RemoteAddr), !isLoopbackHost(r.Host):
			writeError(w, http.StatusForbidden, "forbidden host")
		case !isSafeMethod(r.Method):
			writeError(w, http.StatusMethodNotAllowed, "read only")
		default:
			w.Header().Set("Content-Security-Policy", ancestors)
			w.Header().Set("Referrer-Policy", "no-referrer")
			next.ServeHTTP(w, r)
		}
	})
}

func (s *Server) serveContent(w http.ResponseWriter, r *http.Request) {
	page, ok := s.store.PageByContentKey(r.PathValue("key"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	rest := r.PathValue("rest")
	if rest != "" {
		s.serveFileOf(w, r, page, rest)
		return
	}
	html, source, err := readSource(page.File)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	shown, err := s.withProbe(html, source, page.ID, "http://"+r.Host, s.ownerOrigins()...)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	writeHTML(w, http.StatusOK, shown)
}

// readSource reads a page's file and tells which state of its source that is.
func readSource(file string) (html []byte, source string, err error) {
	html, err = readPageFile(file)
	if err != nil {
		return nil, "", err
	}
	source, err = snapshot.Fingerprint(html, filepath.Dir(file))
	if err != nil {
		return nil, "", err
	}
	return html, source, nil
}

// withProbe is a page as a viewer gets it at origin; source is the state of what it is made of. A page too deeply nested
// to read is served all the same: then what it changes by itself can look like an edit.
func (s *Server) withProbe(page []byte, source, pageID, origin string, shellOrigins ...string) ([]byte, error) {
	written, err := overlay.Written(page)
	if err != nil {
		s.log.Warn("can't tell the page's own changes from edits", "page", pageID, "err", err)
	}
	return overlay.InjectProbe(page, overlay.Probe{
		PageID: pageID, Origin: origin, ShellOrigins: shellOrigins, Written: written, Source: source,
	})
}

// withGuestProbe is a page as a guest gets it: a guest's shell is at the page's own address.
func (s *Server) withGuestProbe(page []byte, source, pageID, origin string) ([]byte, error) {
	return s.withProbe(page, source, pageID, origin, origin)
}

// serveFileOf serves a file from the page's folder and watches it, found or not: a change to a file the page uses, or
// the arrival of one it asked for, reloads the page like an edit to the page itself.
func (s *Server) serveFileOf(w http.ResponseWriter, r *http.Request, page store.Page, rel string) {
	name, ok := siblingName(rel)
	if !ok {
		http.NotFound(w, r)
		return
	}
	dir := filepath.Dir(page.File)
	err := s.watcher.Use(page.ID, filepath.Join(dir, filepath.FromSlash(name)))
	if err != nil {
		s.log.Warn("a file of the page is not watched", "page", page.ID, "file", name, "err", err)
	}
	if !serveSibling(w, dir, name) {
		http.NotFound(w, r)
	}
}

func (s *Server) contentBase(r *http.Request) string {
	// Same site as the shell, so the browser keeps both in one process and drags keep the mouse.
	return "http://" + net.JoinHostPort(hostName(r.Host), strconv.Itoa(s.cfg.ContentPort))
}
