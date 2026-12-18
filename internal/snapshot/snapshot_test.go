package snapshot

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func write(t *testing.T, dir, name, content string) {
	t.Helper()
	path := filepath.Join(dir, name)
	err := os.MkdirAll(filepath.Dir(path), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(path, []byte(content), 0o644)
	if err != nil {
		t.Fatal(err)
	}
}

func TestInlinesLocalFilesAndLeavesTheRestAlone(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	outside := t.TempDir()
	write(t, dir, "img/a.png", "PNG")
	write(t, dir, "style.css", "p{color:red}")
	write(t, dir, "app.js", "console.log(1)")
	write(t, dir, ".env", "SECRET=1")
	write(t, outside, "secret.txt", "nope")
	err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(dir, "link.png"))
	if err != nil {
		t.Fatal(err)
	}
	page := `<!DOCTYPE html>
<html><head>
  <link rel="stylesheet" href="style.css">
  <link rel="canonical" href="page.html">
  <script type="module" src="./app.js"></script>
</head><body>
  <!-- <img src="img/a.png"> in a comment stays -->
  <img src="img/a.png" alt="A &amp; B" data-x='y'>
  <img src="https://example.com/x.png">
  <img src="data:image/gif;base64,R0lG">
  <img src="/rooted.png">
  <img src="../outside.png">
  <img src="link.png">
  <img src=".env">
  <img src="missing.png">
  <img srcset="img/a.png 2x">
  <a href="#top">top</a><p>Ünïcode stays — exactly.</p>
</body></html>`
	write(t, dir, "page.html", page)

	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	got := string(result.HTML)
	for _, want := range []string{
		`<link rel="stylesheet" href="data:text/css;base64,cHtjb2xvcjpyZWR9">`,
		`<link rel="canonical" href="page.html">`,
		`<script type="module" src="data:text/javascript;base64,`,
		`<!-- <img src="img/a.png"> in a comment stays -->`,
		`<img src="data:image/png;base64,UE5H" alt="A &amp; B" data-x="y">`,
		`<img src="https://example.com/x.png">`,
		`<img src="data:image/gif;base64,R0lG">`,
		`<img src="/rooted.png">`,
		`<img src="../outside.png">`,
		`<img src="link.png">`,
		`<img src=".env">`,
		`<p>Ünïcode stays — exactly.</p>`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("output lacks %s", want)
		}
	}
	if strings.Contains(got, "nope") || strings.Contains(got, "U0VDUkVU") {
		t.Error("a file from outside the folder, or a hidden one, got in")
	}
	if strings.Join(result.Inlined, ",") != "style.css,app.js,img/a.png" {
		t.Errorf("inlined = %v", result.Inlined)
	}
	if len(result.Skipped) != 5 {
		t.Errorf("skipped = %q", result.Skipped)
	}
}

func TestRefusesPagesTooBigToPublish(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	big := strings.Repeat("x", maxAssetBytes-1)
	var page strings.Builder
	for i := range 6 {
		name := filepath.Join("assets", string(rune('a'+i))+".png")
		write(t, dir, name, big)
		page.WriteString(`<img src="` + filepath.ToSlash(name) + `">`)
	}
	write(t, dir, "page.html", page.String())
	_, err := Build(filepath.Join(dir, "page.html"))
	if !errors.Is(err, ErrTooBig) {
		t.Fatalf("err = %v", err)
	}
}

func TestRefusesAPageThatIsTooBigOnlyOnceItIsBuilt(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	image := strings.Repeat("x", 9<<19)
	var css strings.Builder
	for _, name := range []string{"a.png", "b.png", "c.png"} {
		write(t, dir, name, image)
		css.WriteString(".x{background:url(" + name + ")}")
	}
	write(t, dir, "site.css", css.String())
	write(t, dir, "page.html", `<link rel="stylesheet" href="site.css">`)
	_, err := Build(filepath.Join(dir, "page.html"))
	if !errors.Is(err, ErrTooBig) {
		t.Fatalf("err = %v", err)
	}
}

func TestLeavesOutAFileOverTheLimitForOneFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "fits.png", strings.Repeat("x", maxAssetBytes))
	write(t, dir, "big.png", strings.Repeat("x", maxAssetBytes+1))
	write(t, dir, "page.html", `<img src="fits.png"><img src="big.png">`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(result.Inlined, []string{"fits.png"}) {
		t.Errorf("inlined = %v, want only the file that fits", result.Inlined)
	}
	if !slices.Equal(result.Skipped, []string{"big.png: bigger than 5 MB"}) {
		t.Errorf("skipped = %q", result.Skipped)
	}
	if !strings.Contains(string(result.HTML), `<img src="big.png">`) {
		t.Error("the reference to the file left out should stay as written")
	}
}

func TestSaysWhyAFileStayedOut(t *testing.T) {
	t.Parallel()
	dir, outside := t.TempDir(), t.TempDir()
	write(t, outside, "secret.png", "nope")
	err := os.Symlink(filepath.Join(outside, "secret.png"), filepath.Join(dir, "link.png"))
	if err != nil {
		t.Fatal(err)
	}
	write(t, dir, "folder/a.png", "PNG")
	write(t, dir, "page.html", `<img src="missing.png"><img src="link.png"><img src="folder">`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Skipped) != 3 {
		t.Fatalf("skipped = %q", result.Skipped)
	}
	if result.Skipped[0] != "missing.png: not found in the page's folder" {
		t.Errorf("a missing file: %q", result.Skipped[0])
	}
	if !strings.HasPrefix(result.Skipped[1], "link.png: can't be opened: ") {
		t.Errorf("a link out of the folder: %q", result.Skipped[1])
	}
	if result.Skipped[2] != "folder: not a file" {
		t.Errorf("a folder: %q", result.Skipped[2])
	}
}

func TestInlinesCSSURLsAndReportsWhatStaysOut(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "bg.png", "BG")
	write(t, dir, "css/site.css", `@import "more.css"; body{background:url(../bg.png)} .x{fill:url("#grad")}`)
	write(t, dir, "font.woff2", "FONT")
	page := `<html><head><link rel="stylesheet" href="css/site.css">
<style>@font-face{src:url('font.woff2')}</style></head>
<body style="background-image: url(bg.png)">
<a href="other.html">next</a> <a href="#top">top</a> <a href="https://example.com">out</a>
<iframe src="embed.html"></iframe>
<img src="x.png" srcset="x@2x.png 2x">
<script>const config = { password: "hunter22hunter" };</script>
<object data="notes.txt"></object>
</body></html>`
	write(t, dir, "page.html", page)
	got, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	out := string(got.HTML)
	for _, leftover := range []string{"url(bg.png)", "url('font.woff2')", `href="css/site.css"`} {
		if strings.Contains(out, leftover) {
			t.Errorf("local CSS reference %s left in:\n%s", leftover, out)
		}
	}
	for _, want := range []string{"bg.png", "css/site.css", "font.woff2"} {
		if !slices.Contains(got.Inlined, want) {
			t.Errorf("inlined %v lacks %s", got.Inlined, want)
		}
	}
	skipped := strings.Join(got.Skipped, "\n")
	for _, want := range []string{
		"css/more.css: @import", "other.html (<a href>)", "embed.html (<iframe src>)",
		"x@2x.png: not found", "notes.txt (<object data>)", "x.png: not found",
	} {
		if !strings.Contains(skipped, want) {
			t.Errorf("skipped lacks %q:\n%s", want, skipped)
		}
	}
	if strings.Contains(skipped, "top") || strings.Contains(skipped, "example.com") || strings.Contains(skipped, "#grad") {
		t.Errorf("in-page or remote references reported:\n%s", skipped)
	}
	secrets := strings.Join(got.Secrets, "\n")
	if !strings.Contains(secrets, "the page seems to contain a password") {
		t.Errorf("secrets: %v", got.Secrets)
	}
	again, err := Build(filepath.Join(dir, "page.html"))
	if err != nil || again.Checksum != got.Checksum || got.Bytes != len(got.HTML) || len(got.Checksum) != 64 {
		t.Errorf("checksum not stable: %s %s", got.Checksum, again.Checksum)
	}
}

func TestFlagsCredentialsInTextFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "config.js", "export const key = 'AKIAABCDEFGHIJKLMNOP';")
	write(t, dir, "page.html", `<script src="config.js"></script><p>ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</p>`)
	got, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"the page seems to contain a GitHub token", "config.js seems to contain an AWS access key"}
	if !slices.Equal(got.Secrets, want) {
		t.Errorf("secrets = %v, want %v", got.Secrets, want)
	}
}

func TestStylesheetsThatImportEachOtherDontLoop(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "a.css", `@import url(b.css?v=2); p{color:red}`)
	write(t, dir, "b.css", `@import url("a.css"); @import "b.css"; p{background:url(b.css)}`)
	write(t, dir, "page.html", `<link rel="stylesheet" href="a.css"><p>x</p>`)

	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(result.Inlined, []string{"a.css"}) {
		t.Errorf("inlined %v, want only the stylesheet the page links", result.Inlined)
	}
	if !slices.ContainsFunc(result.Skipped, func(reason string) bool { return strings.HasPrefix(reason, "b.css: @import") }) {
		t.Errorf("the import left out isn't reported: %v", result.Skipped)
	}
}

func TestLeavesUntouchedTagsByteForByte(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	page := `<a title="A &amp; B" href="?a=1&amp;b=2">x</a><svg viewBox="0 0 1 1"><path d="M0 0"/></svg>`
	write(t, dir, "page.html", page)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	if string(result.HTML) != page {
		t.Errorf("got  %s\nwant %s", result.HTML, page)
	}
}

func TestInlinesSVGImagesAndReportsSpriteFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "chart.png", "PNG")
	write(t, dir, "page.html", `<svg><image href="chart.png"/><image xlink:href="chart.png"/><use href="sprite.svg#icon"/><use href="#local"/></svg>`)

	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(result.HTML), `="data:image/png;base64,UE5H"`) != 2 {
		t.Errorf("the SVG images were not inlined: %s", result.HTML)
	}
	if len(result.Skipped) != 1 || !strings.Contains(result.Skipped[0], "sprite.svg") {
		t.Errorf("skipped = %q, want only the sprite file", result.Skipped)
	}
}

func TestInlinesEveryImageASrcsetLists(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "a.png", "A")
	write(t, dir, "a@2x.png", "B")
	write(t, dir, "page.html", `<picture><source srcset="a@2x.png 2x, a.png 1x" media="(min-width: 1px)">`+
		`<img src="a.png" srcset="a.png 1x,a@2x.png 2x, https://example.com/c.png 3x"></picture>`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	got := string(result.HTML)
	for _, want := range []string{
		`<source srcset="data:image/png;base64,Qg== 2x, data:image/png;base64,QQ== 1x" media="(min-width: 1px)">`,
		`srcset="data:image/png;base64,QQ== 1x, data:image/png;base64,Qg== 2x, https://example.com/c.png 3x"`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("output lacks %s:\n%s", want, got)
		}
	}
	if len(result.Skipped) != 0 {
		t.Errorf("skipped = %q", result.Skipped)
	}
}

func TestDropsASrcsetWithAnImageThatCantBeBuiltIn(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "a.png", "A")
	write(t, dir, "page.html", `<img src="a.png" srcset="a.png 1x, gone.png 2x" alt="x">`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(result.HTML), `<img src="data:image/png;base64,QQ==" alt="x">`) {
		t.Errorf("the srcset stayed:\n%s", result.HTML)
	}
	want := "gone.png: not found in the page's folder"
	if !slices.Equal(result.Skipped, []string{want}) {
		t.Errorf("skipped = %q", result.Skipped)
	}
}

func TestSplitsASrcsetLikeBrowsersDo(t *testing.T) {
	t.Parallel()
	got := parseSrcset(" a.png, b.png 2x ,  data:image/png;base64,QQ== 3x,c.png 100w")
	want := []srcsetCandidate{{"a.png", ""}, {"b.png", "2x"}, {"data:image/png;base64,QQ==", "3x"}, {"c.png", "100w"}}
	if !slices.Equal(got, want) {
		t.Errorf("parseSrcset = %q", got)
	}
}

func TestGivesAudioVideoAndFontsTheirTypes(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]string{
		"a.m4a": "audio/mp4", "a.ogg": "audio/ogg", "a.opus": "audio/ogg", "a.flac": "audio/flac", "a.aac": "audio/aac",
		"a.mov": "video/quicktime", "a.ogv": "video/ogg", "a.TTF": "font/ttf", "a.otf": "font/otf",
	} {
		if MediaType(name) != want {
			t.Errorf("MediaType(%s) = %s, want %s", name, MediaType(name), want)
		}
	}
}

func TestReportsWhatScriptsLoadWhileTheyRun(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "js/mod.js", "import { x } from './util.js';\nimport 'lit';\nconst d = await import(\"../lazy.js\");\n"+
		"export * from './more.js';\nfetch('https://example.com/a');\nfetch(`data/b.json`);")
	write(t, dir, "page.html", `<script type="module" src="js/mod.js"></script>`+
		`<script>fetch("files/data.json").then(r => r.json())</script>`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"js/mod.js: imports js/util.js, which isn't built in, so the script fails for viewers",
		"js/mod.js: imports lazy.js, which isn't built in, so the script fails for viewers",
		"js/mod.js: imports js/more.js, which isn't built in, so the script fails for viewers",
		"js/mod.js: loads data/b.json while it runs, which viewers can't get",
		"a <script> in the page: loads files/data.json while it runs, which viewers can't get",
	}
	if !slices.Equal(result.Skipped, want) {
		t.Errorf("skipped =\n%s", strings.Join(result.Skipped, "\n"))
	}
}

func TestSaysPlainlyWhyRootedAndOutsidePathsStayOut(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "page.html", `<img src="/img/a.png"><img src="../b.png"><p style="background:url(/c.png)">`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"/img/a.png: starts with /, so it isn't in the page's folder; use a path relative to the page",
		"../b.png: is outside the page's folder, so it's never published",
		"/c.png: starts with /, so it isn't in the page's folder; use a path relative to the page",
	}
	if !slices.Equal(result.Skipped, want) {
		t.Errorf("skipped =\n%s", strings.Join(result.Skipped, "\n"))
	}
}
