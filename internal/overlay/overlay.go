// Package overlay builds the shell and probe of fusen's comment layer and serves their scripts.
package overlay

import (
	"bytes"
	"html"
	"io/fs"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/web"
)

// Shell describes the owner's or a guest's view of a page.
type Shell struct {
	PageID      string
	API         string
	Role        people.Role
	Title       string
	Frame       string
	FrameOrigin string
	Sandbox     string
	Site        string
}

// SandboxGuest gives a shared copy no origin, so its scripts can't use the guest's cookie.
const SandboxGuest = "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"

// SandboxOwner keeps the page's origin but blocks navigating the shell without a click.
const SandboxOwner = SandboxGuest + " allow-same-origin allow-top-navigation-by-user-activation"

// ShellHTML is the shell page.
func ShellHTML(shell *Shell) []byte {
	var out strings.Builder
	out.WriteString(`<!doctype html><html lang="en"><head><meta charset="utf-8">`)
	out.WriteString(`<meta name="viewport" content="width=device-width, initial-scale=1">`)
	out.WriteString(`<title>` + html.EscapeString(shell.Title) + ` · fusen</title>`)
	out.WriteString(`<link rel="icon" href="/favicon.svg">`)
	out.WriteString(`<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}` +
		`#fusen-page{position:fixed;inset:0;width:100%;height:100%;border:0;display:block;background:#fff}</style>`)
	out.WriteString(`</head><body>`)
	out.WriteString(`<iframe id="fusen-page" title="` + html.EscapeString(shell.Title) + `" src="` + html.EscapeString(shell.Frame) + `"`)
	if shell.Sandbox != "" {
		out.WriteString(` sandbox="` + html.EscapeString(shell.Sandbox) + `"`)
	}
	out.WriteString(` allow="clipboard-write; fullscreen"></iframe>`)
	out.WriteString(`<script type="module" src="/_fusen/app.js"` +
		` data-fusen-page="` + html.EscapeString(shell.PageID) + `"` +
		` data-fusen-api="` + html.EscapeString(shell.API) + `"` +
		` data-fusen-role="` + html.EscapeString(string(shell.Role)) + `"` +
		` data-fusen-frame-origin="` + html.EscapeString(shell.FrameOrigin) + `"` +
		` data-fusen-site="` + html.EscapeString(shell.Site) + `"></script>`)
	out.WriteString(`</body></html>`)
	return []byte(out.String())
}

// HomeHTML is the owner's home page, drawn by home.js.
func HomeHTML(site string) []byte {
	return []byte(`<!doctype html><html lang="en"><head><meta charset="utf-8">` +
		`<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">` +
		`<title>fusen</title><link rel="icon" href="/favicon.svg"><style>body{margin:0}</style>` +
		`</head><body><script type="module" src="/_fusen/home.js" data-fusen-page="" data-fusen-role="owner"` +
		` data-fusen-site="` + html.EscapeString(site) + `"></script></body></html>`)
}

// ShellPolicy is the shell's CSP; connect lists extra sources, as older Safari won't count wss:// as 'self'.
func ShellPolicy(frameSource string, connect ...string) string {
	return "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
		"connect-src " + strings.Join(append([]string{"'self'"}, connect...), " ") + "; frame-src " + frameSource +
		"; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
}

// Probe tells the probe which page it is in, who may talk to it, what the page's file says (see Written), and which
// state of its source this is: by Source the probe knows a page that was edited from one that only loaded again. Origin
// is where the page is served, which is where the probe's scripts come from.
type Probe struct {
	PageID       string
	Origin       string
	ShellOrigins []string
	Written      string
	Source       string
}

const probeFolder = "/_fusen/"

var lastBody = regexp.MustCompile(`(?i)</body\s*>`)

// InjectProbe adds the probe's script before the last </body>, or at the end, and lets it work on a page that limits
// what it accepts.
func InjectProbe(page []byte, probe Probe) ([]byte, error) {
	allowed, err := allowProbe(page, probe.Origin+probeFolder)
	if err != nil {
		return nil, err
	}
	return insertLast(allowed, []byte(`<script type="module" src="`+probeFolder+`probe.js"`+
		` data-fusen-probe="`+html.EscapeString(probe.PageID)+`"`+
		` data-fusen-shell="`+html.EscapeString(strings.Join(probe.ShellOrigins, " "))+`"`+
		` data-fusen-file="`+html.EscapeString(probe.Source)+`"`+
		` data-fusen-written="`+html.EscapeString(probe.Written)+`"></script>`)), nil
}

func insertLast(page, tag []byte) []byte {
	matches := lastBody.FindAllIndex(page, -1)
	if len(matches) == 0 {
		return append(bytes.Clone(page), tag...)
	}
	at := matches[len(matches)-1][0]
	return slices.Concat(page[:at], tag, page[at:])
}

var moduleName = regexp.MustCompile(`^[a-z-]+\.js$`)

// What the probe loads, by the folder it is in: its own modules, and the library that draws a photo.
var probeFiles = map[string][]string{
	"overlay": {"probe.js", "anchors.js", "blocks.js", "changes.js", "diff.js", "theme.js", "styles.js", "tokens.js", "colors.js", "views.js", "keys.js", "reveal.js", "opens.js", "boxes.js", "spots.js", "sight.js", "follow.js", "motion.js", "reading.js", "again.js", "search.js", "limits.js", "photo.js", "geometry.js"},
	"vendor":  {"snapdom.js"},
}

const moduleType = "text/javascript; charset=utf-8"

// ModuleOptions say which scripts a port serves, and to whom.
type ModuleOptions struct {
	ProbeOnly bool
	AnyOrigin bool
}

// Modules serves the overlay's scripts, or the vendored ones, under /_fusen/.
func Modules(dir string, opts ModuleOptions) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("file")
		if !moduleName.MatchString(name) || (opts.ProbeOnly && !slices.Contains(probeFiles[dir], name)) {
			http.NotFound(w, r)
			return
		}
		body, err := fs.ReadFile(web.Overlay, dir+"/"+name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", moduleType)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if opts.AnyOrigin {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		}
		_, _ = w.Write(body)
	}
}

// Favicon serves the logo: GET /favicon.svg.
func Favicon(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "image/svg+xml")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(web.Logo)
}
