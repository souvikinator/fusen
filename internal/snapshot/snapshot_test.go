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
		`<img src="data:image/png;base64,UE5H" alt="A &amp; B" data-x="y" data-fusen-src="img/a.png">`,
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
<iframe src="embed.html"></iframe> <iframe src="https://example.com/chart"></iframe>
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
		"css/more.css: @import", "other.html (<a href>)",
		"x@2x.png: not found", "notes.txt (<object data>)", "x.png: not found",
	} {
		if !strings.Contains(skipped, want) {
			t.Errorf("skipped lacks %q:\n%s", want, skipped)
		}
	}
	if !strings.Contains(out, `<iframe src="about:blank">`) || strings.Contains(out, "embed.html") {
		t.Errorf("the local frame isn't left empty:\n%s", out)
	}
	if !strings.Contains(out, `<iframe src="https://example.com/chart">`) {
		t.Errorf("a frame of another site lost its address:\n%s", out)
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

func TestPacksEveryPictureASrcsetOffers(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "a.png", "A")
	write(t, dir, "a@2x.png", "B")
	elsewhere := `<img srcset="https://example.com/1.png 1x,https://example.com/2.png 2x">`
	write(t, dir, "page.html", `<picture><source srcset="a@2x.png 2x, a.png 1x" media="(min-width: 1px)">`+
		`<img src="a.png" srcset="a.png 1x,a@2x.png 2x, https://example.com/c.png 3x"></picture>`+elsewhere)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`<source srcset="data:image/png;base64,Qg== 2x, data:image/png;base64,QQ== 1x" media="(min-width: 1px)">`,
		`srcset="data:image/png;base64,QQ== 1x, data:image/png;base64,Qg== 2x, https://example.com/c.png 3x"`,
		elsewhere,
	} {
		if !strings.Contains(string(result.HTML), want) {
			t.Errorf("the copy lacks %s:\n%s", want, result.HTML)
		}
	}
	if !slices.Equal(result.Inlined, []string{"a@2x.png", "a.png"}) || len(result.Skipped) != 0 {
		t.Errorf("inlined %q, skipped %q", result.Inlined, result.Skipped)
	}
}

func TestTakesAPictureItCannotPackOffTheSrcset(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "a.png", "A")
	write(t, dir, "page.html", `<img srcset="a.png 1x, gone.png 2x"><img src="a.png" srcset="gone.png 2x">`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	want := `<img srcset="data:image/png;base64,QQ== 1x"><img src="data:image/png;base64,QQ==" srcset="" data-fusen-src="a.png">`
	if string(result.HTML) != want {
		t.Errorf("got  %s\nwant %s", result.HTML, want)
	}
	if !slices.Equal(result.Skipped, []string{"gone.png: not found in the page's folder"}) {
		t.Errorf("skipped = %q", result.Skipped)
	}
}

func TestASrcsetCountsTowardsTheSizeLimit(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "big.png", strings.Repeat("x", maxAssetBytes))
	write(t, dir, "page.html", `<img srcset="`+strings.Repeat("big.png 1x, ", maxTotalBytes/maxAssetBytes)+`">`)
	_, err := Build(filepath.Join(dir, "page.html"))
	if !errors.Is(err, ErrTooBig) {
		t.Errorf("err = %v", err)
	}
}

func TestSplitsASrcsetLikeBrowsersDo(t *testing.T) {
	t.Parallel()
	got := parseSrcset(" a.png, b.png 2x ,\n data:image/png;base64,QQ== 3x,c.png 100w")
	want := []candidate{{"a.png", ""}, {"b.png", "2x"}, {"data:image/png;base64,QQ==", "3x"}, {"c.png", "100w"}}
	if !slices.Equal(got, want) {
		t.Errorf("parseSrcset = %q", got)
	}
	if len(parseSrcset(" , ")) != 0 {
		t.Errorf("an empty srcset offers %q", parseSrcset(" , "))
	}
}

func TestGivesSoundVideoAndFontsTheirTypes(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]string{
		"a.m4a": "audio/mp4", "a.ogg": "audio/ogg", "a.opus": "audio/ogg", "a.flac": "audio/flac", "a.aac": "audio/aac",
		"a.mov": "video/quicktime", "a.m4v": "video/mp4", "a.ogv": "video/ogg", "a.TTF": "font/ttf", "a.otf": "font/otf",
		"a.unknown": "application/octet-stream",
	} {
		if MediaType(name) != want {
			t.Errorf("MediaType(%s) = %s, want %s", name, MediaType(name), want)
		}
	}
}

func TestSaysThatAPathFromTheSitesRootStaysOut(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write(t, dir, "page.html", `<img src="/img/a.png"><p style="background:url(/c.png)"><img src="//example.com/d.png"></p>`)
	result, err := Build(filepath.Join(dir, "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"/img/a.png: starts with /, which isn't the page's folder; use a path relative to the page",
		"/c.png: starts with /, which isn't the page's folder; use a path relative to the page",
	}
	if !slices.Equal(result.Skipped, want) {
		t.Errorf("skipped =\n%s", strings.Join(result.Skipped, "\n"))
	}
}

func fingerprintOf(t *testing.T, dir, page string) string {
	t.Helper()
	sum, err := Fingerprint([]byte(page), dir)
	if err != nil {
		t.Fatal(err)
	}
	return sum
}

func TestAFingerprintChangesWithThePageAndTheSourcesItNames(t *testing.T) {
	t.Parallel()
	const page = `<link rel="stylesheet" href="style.css"><link rel="icon" href="icon.css"><link rel="alternate stylesheet" href="other.css">` +
		`<script src="./app.js?v=2"></script><script src="late.js"></script><img src="a.png"><p>x</p>`
	dir := t.TempDir()
	write(t, dir, "style.css", "p{color:red}")
	write(t, dir, "icon.css", "an icon")
	write(t, dir, "app.js", "draw(1)")
	write(t, dir, "a.png", "PNG")
	first := fingerprintOf(t, dir, page)
	if fingerprintOf(t, dir, page) != first {
		t.Error("the same page and files gave another fingerprint")
	}
	changes := []struct {
		what, name, content string
		isSource            bool
	}{
		{"a picture", "a.png", "another PNG", false},
		{"a file the page doesn't name", "other.js", "draw(9)", false},
		{"a link that is no stylesheet", "icon.css", "another icon", false},
		{"a script", "app.js", "draw(2)", true},
		{"a stylesheet", "style.css", "p{color:blue}", true},
		{"a stylesheet among other kinds of link", "other.css", "p{color:green}", true},
		{"a script that arrives", "late.js", "late()", true},
	}
	last := first
	for _, change := range changes {
		write(t, dir, change.name, change.content)
		now := fingerprintOf(t, dir, page)
		if (now != last) != change.isSource {
			t.Errorf("after a change to %s the fingerprint changed: %v, want %v", change.what, now != last, change.isSource)
		}
		last = now
	}
	if fingerprintOf(t, dir, page+" ") == last {
		t.Error("a change to the page itself left the fingerprint as it was")
	}
}

func TestAFingerprintChangesWithWhatAFramedPageNames(t *testing.T) {
	t.Parallel()
	const page = `<iframe src="parts/inner.html"></iframe><iframe src="doc.pdf"></iframe>`
	dir := t.TempDir()
	write(t, dir, "parts/inner.html", `<script src="inner.js"></script><iframe src="../loop.html"></iframe>`)
	write(t, dir, "parts/inner.js", "inner(1)")
	write(t, dir, "loop.html", `<iframe src="parts/inner.html"></iframe><iframe src="loop.html"></iframe>`)
	write(t, dir, "doc.pdf", "PDF")
	changes := []struct {
		what, name, content string
		isSource            bool
	}{
		{"a framed file that is no page", "doc.pdf", "another PDF", false},
		{"a script of a framed page", "parts/inner.js", "inner(2)", true},
		{"a page framed by a framed page", "loop.html", `<iframe src="parts/inner.html"></iframe><p>x</p>`, true},
		{"a framed page", "parts/inner.html", `<script src="inner.js"></script>`, true},
	}
	last := fingerprintOf(t, dir, page)
	for _, change := range changes {
		write(t, dir, change.name, change.content)
		now := fingerprintOf(t, dir, page)
		if (now != last) != change.isSource {
			t.Errorf("after a change to %s the fingerprint changed: %v, want %v", change.what, now != last, change.isSource)
		}
		last = now
	}
}

func TestAFingerprintLeavesOutWhatThePageCannotGet(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	outside := t.TempDir()
	write(t, outside, "shared.js", "shared()")
	write(t, dir, ".hidden/app.js", "hidden()")
	write(t, dir, "folder.js/inner.js", "inner()")
	err := os.Symlink(filepath.Join(outside, "shared.js"), filepath.Join(dir, "linked.js"))
	if err != nil {
		t.Fatal(err)
	}
	page := `<script src="../` + filepath.Base(outside) + `/shared.js"></script><script src="/rooted.js"></script>` +
		`<script src=".hidden/app.js"></script><script src="folder.js"></script><script src="linked.js"></script>` +
		`<script src="https://example.com/app.js"></script><script src="gone.js"></script><script>inline()</script>`
	if fingerprintOf(t, dir, page) != Checksum([]byte(page)) {
		t.Error("a file the page can't get is in its fingerprint")
	}
}
