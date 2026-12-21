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
)

func (s *Server) contentHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /favicon.svg", overlay.Favicon)
	mux.Handle("GET /_fusen/{file}", overlay.Modules("overlay", overlay.ModuleOptions{ProbeOnly: true}))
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
		if !serveSibling(w, filepath.Dir(page.File), rest) {
			http.NotFound(w, r)
		}
		return
	}
	html, err := readPageFile(page.File)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	probe := overlay.Probe{PageID: page.ID, ShellOrigins: s.ownerOrigins()}
	writeHTML(w, http.StatusOK, overlay.InjectProbe(html, probe))
}

func (s *Server) contentBase(r *http.Request) string {
	// Same site as the shell, so the browser keeps both in one process and drags keep the mouse.
	return "http://" + net.JoinHostPort(hostName(r.Host), strconv.Itoa(s.cfg.ContentPort))
}
