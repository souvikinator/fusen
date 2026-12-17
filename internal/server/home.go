package server

import (
	"net/http"

	"github.com/souvikinator/fusen/internal/overlay"
)

func (s *Server) serveHome(w http.ResponseWriter, _ *http.Request) {
	writeShell(w, http.StatusOK, overlay.HomeHTML(s.site), overlay.ShellPolicy("'none'"))
}

func serveNoPage(w http.ResponseWriter) {
	page := smallPage(`body{max-width:520px;margin:80px auto;padding:0 16px}h1{font-size:20px;margin:0 0 6px}`+
		`p{margin:0 0 14px;color:var(--muted)}a{color:var(--ink)}`,
		`<h1>This page isn’t in fusen</h1>`+
			`<p>It was removed, or the link is wrong. Removing a page never deletes its file.</p>`+
			`<p><a href="/">See all pages</a></p>`)
	writeShell(w, http.StatusNotFound, page, overlay.ShellPolicy("'none'"))
}
