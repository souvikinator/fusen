// Package snapshot freezes a page and its local files into one self-contained HTML file.
package snapshot

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/net/html"
)

const (
	maxAssetBytes = 5 << 20
	maxTotalBytes = 20 << 20
)

// ErrTooBig means the frozen page would be over maxTotalBytes.
var ErrTooBig = fmt.Errorf("the page with its files is too big to publish (over %d MB)", maxTotalBytes>>20)

// Result is a frozen page and what went into it.
type Result struct {
	HTML     []byte `json:"-"`
	Checksum string `json:"checksum"`
	// Source is the Fingerprint of what was packed.
	Source  string   `json:"source"`
	Bytes   int      `json:"bytes"`
	Inlined []string `json:"inlined"`
	Skipped []string `json:"skipped"`
	Secrets []string `json:"secrets"`
}

const (
	srcAttr  = "src"
	hrefAttr = "href"
	linkTag  = "link"
	imgTag   = "img"
	cssType  = "text/css"
	oggType  = "audio/ogg"
)

// pictureAttr keeps the address a picture has in the page beside its file in the shared copy: the overlay tells by it
// whether a commented picture is still the same one, on the laptop and on a link alike.
const pictureAttr = "data-fusen-src"

var inlinable = map[string][]string{
	imgTag:   {srcAttr},
	"source": {srcAttr},
	"video":  {srcAttr, "poster"},
	"audio":  {srcAttr},
	"script": {srcAttr},
	linkTag:  {hrefAttr},
	"input":  {srcAttr},
	"image":  {hrefAttr, "xlink:href"},
}

// frameTags show another page inside this one. A shared copy can't carry a page from the folder, so such a frame is
// left empty: its address would load the share host's own page instead.
var frameTags = []string{"iframe", "frame"}

// srcsetTags offer the browser several files for one picture, to choose from by screen.
var srcsetTags = []string{imgTag, "source"}

var addresses = map[string][]string{
	"a":      {hrefAttr},
	"object": {"data"},
	"embed":  {srcAttr},
	"form":   {"action"},
	"track":  {srcAttr},
	"use":    {hrefAttr, "xlink:href"},
}

// Build freezes the HTML file at file.
func Build(file string) (Result, error) {
	page, err := os.ReadFile(file)
	if err != nil {
		return Result{}, fmt.Errorf("read page: %w", err)
	}
	root, err := os.OpenRoot(filepath.Dir(file))
	if err != nil {
		return Result{}, fmt.Errorf("open page folder: %w", err)
	}
	defer func() { _ = root.Close() }()
	b := &builder{root: root, total: int64(len(page))}
	b.scan("the page", page)
	out, err := b.rewrite(page)
	if err != nil {
		return Result{}, err
	}
	if len(out) > maxTotalBytes {
		return Result{}, ErrTooBig
	}
	source, err := Fingerprint(page, filepath.Dir(file))
	if err != nil {
		return Result{}, err
	}
	return Result{
		HTML: out, Checksum: Checksum(out), Source: source, Bytes: len(out),
		Inlined: nonNil(b.inlined), Skipped: nonNil(b.skipped), Secrets: nonNil(b.secrets),
	}, nil
}

func nonNil(list []string) []string {
	if list == nil {
		return []string{}
	}
	return list
}

type builder struct {
	root    *os.Root
	total   int64
	inlined []string
	skipped []string
	secrets []string
}

func (b *builder) rewrite(page []byte) ([]byte, error) {
	var out bytes.Buffer
	tokens := html.NewTokenizer(bytes.NewReader(page))
	inStyle := false
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			if errors.Is(tokens.Err(), io.EOF) {
				return out.Bytes(), nil
			}
			return nil, fmt.Errorf("read page: %w", tokens.Err())
		}
		rendered, opensStyle, err := b.token(tokens, kind, inStyle)
		if err != nil {
			return nil, err
		}
		out.Write(rendered)
		inStyle = opensStyle
	}
}

func (b *builder) token(tokens *html.Tokenizer, kind html.TokenType, inStyle bool) (rendered []byte, opensStyle bool, err error) {
	raw := bytes.Clone(tokens.Raw())
	switch {
	case kind == html.TextToken && inStyle:
		css, err := b.inlineCSS(raw, "")
		return css, false, err
	case kind == html.StartTagToken, kind == html.SelfClosingTagToken:
		token := tokens.Token()
		opensStyle = kind == html.StartTagToken && token.Data == "style"
		changed, err := b.inlineTag(&token)
		if err != nil || !changed {
			return raw, opensStyle, err
		}
		return []byte(token.String()), opensStyle, nil
	default:
		return raw, false, nil
	}
}

func (b *builder) inlineTag(token *html.Token) (bool, error) {
	attrs := inlinable[token.Data]
	if token.Data == linkTag && !isInlinableLink(token) {
		attrs = nil
	}
	changed := false
	picture := ""
	for i := range token.Attr {
		attr := &token.Attr[i]
		value, err := b.packedValue(token.Data, attrs, attr)
		if err != nil {
			return false, err
		}
		if value == attr.Val {
			continue
		}
		if token.Data == imgTag && attr.Key == srcAttr {
			picture = attr.Val
		}
		attr.Val = value
		changed = true
	}
	if picture != "" {
		token.Attr = append(token.Attr, html.Attribute{Key: pictureAttr, Val: picture})
	}
	return changed, nil
}

// packedValue is what an attribute of tag is in the shared copy. attrs are the tag's attributes whose files get packed in.
func (b *builder) packedValue(tag string, attrs []string, attr *html.Attribute) (string, error) {
	switch {
	case slices.Contains(attrs, attr.Key):
		packed, err := b.dataURL(attr.Val, "")
		return cmp.Or(packed, attr.Val), err
	case attr.Key == "srcset" && slices.Contains(srcsetTags, tag):
		return b.packedSrcset(attr.Val)
	case attr.Key == srcAttr && slices.Contains(frameTags, tag):
		return emptyFrame(attr.Val), nil
	case attr.Key == "style" && strings.Contains(attr.Val, "url("):
		css, err := b.inlineCSS([]byte(attr.Val), "")
		return string(css), err
	default:
		b.noteAddress(tag, attr)
		return attr.Val, nil
	}
}

// emptyFrame is the address a frame keeps in the shared copy: none for a page from the folder, its own for any other.
func emptyFrame(src string) string {
	_, ok := localPath(src)
	if !ok {
		return src
	}
	return "about:blank"
}

func (b *builder) noteAddress(tag string, attr *html.Attribute) {
	if !slices.Contains(addresses[tag], attr.Key) {
		return
	}
	rel, ok := localPath(attr.Val)
	if ok {
		b.skip(fmt.Sprintf("%s (<%s %s>): points at a local file, which viewers can't open", rel, tag, attr.Key))
	}
}

func (b *builder) skip(reason string) { b.skipped = addOnce(b.skipped, reason) }

func addOnce(list []string, item string) []string {
	if slices.Contains(list, item) {
		return list
	}
	return append(list, item)
}

const stylesheetRel = "stylesheet"

var inlinableRels = []string{stylesheetRel, "icon", "apple-touch-icon"}

func isInlinableLink(token *html.Token) bool {
	return slices.ContainsFunc(inlinableRels, func(rel string) bool { return hasRel(token, rel) })
}

func hasRel(token *html.Token, rel string) bool {
	for _, attr := range token.Attr {
		if attr.Key == "rel" && slices.Contains(strings.Fields(strings.ToLower(attr.Val)), rel) {
			return true
		}
	}
	return false
}

var (
	cssURL    = regexp.MustCompile(`url\(\s*(['"]?)([^'")]*)(['"]?)\s*\)`)
	cssImport = regexp.MustCompile(`@import\s+(?:url\()?\s*['"]?([^'")\s;]+)`)
)

func (b *builder) inlineCSS(css []byte, dir string) ([]byte, error) {
	for _, match := range cssImport.FindAllSubmatch(css, -1) {
		rel, ok := localPath(string(match[1]))
		if ok {
			b.skip(path.Join(dir, rel) + ": @import isn't built in; viewers won't get those styles")
		}
	}
	out := make([]byte, 0, len(css))
	copied := 0
	for _, at := range cssURL.FindAllSubmatchIndex(css, -1) {
		ref := string(css[at[4]:at[5]])
		if isStylesheet(ref) {
			continue
		}
		inlined, err := b.dataURL(ref, dir)
		if err != nil {
			return nil, err
		}
		if inlined == "" {
			continue
		}
		out = append(out, css[copied:at[0]]...)
		out = append(out, `url("`+inlined+`")`...)
		copied = at[1]
	}
	return append(out, css[copied:]...), nil
}

func isStylesheet(ref string) bool {
	rel, ok := localPath(ref)
	return ok && MediaType(rel) == cssType
}

func (b *builder) dataURL(ref, dir string) (string, error) {
	if isRooted(ref) {
		b.skip(ref + ": starts with /, which isn't the page's folder; use a path relative to the page")
		return "", nil
	}
	rel, ok := localPath(ref)
	if !ok {
		return "", nil
	}
	rel = path.Join(dir, rel)
	if IsHidden(rel) {
		b.skip(rel + ": hidden files are never published")
		return "", nil
	}
	data, err := b.read(rel)
	switch {
	case errors.Is(err, ErrTooBig):
		return "", err
	case err != nil:
		b.skip(fmt.Sprintf("%s: %v", rel, err))
		return "", nil
	}
	kind := MediaType(rel)
	if isText(kind) {
		b.scan(rel, data)
	}
	if kind == cssType {
		data, err = b.inlineCSS(data, path.Dir(rel))
		if err != nil {
			return "", err
		}
	}
	b.inlined = addOnce(b.inlined, rel)
	return "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

var (
	errAssetTooBig = fmt.Errorf("bigger than %d MB", maxAssetBytes>>20)
	errNotFound    = errors.New("not found in the page's folder")
	errNotFile     = errors.New("not a file")
)

func (b *builder) read(rel string) ([]byte, error) {
	file, err := b.root.Open(filepath.FromSlash(rel))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil, errNotFound
	case err != nil:
		return nil, fmt.Errorf("can't be opened: %w", err)
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil {
		return nil, fmt.Errorf("can't be read: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, errNotFile
	}
	data, err := io.ReadAll(io.LimitReader(file, maxAssetBytes+1))
	if err != nil {
		return nil, fmt.Errorf("can't be read: %w", err)
	}
	if len(data) > maxAssetBytes {
		return nil, errAssetTooBig
	}
	b.total += int64(len(data)) * 4 / 3
	if b.total > maxTotalBytes {
		return nil, ErrTooBig
	}
	return data, nil
}

// sitePath is the path in ref when ref names no other site.
func sitePath(ref string) string {
	parsed, err := url.Parse(strings.TrimSpace(ref))
	if err != nil || parsed.Scheme != "" || parsed.Host != "" {
		return ""
	}
	return parsed.Path
}

func isRooted(ref string) bool { return strings.HasPrefix(sitePath(ref), "/") }

func localPath(ref string) (string, bool) {
	file := sitePath(ref)
	if file == "" || strings.HasPrefix(file, "/") {
		return "", false
	}
	clean := path.Clean(file)
	if clean == "." {
		return "", false
	}
	return clean, true
}

// IsHidden reports whether a slash-separated path is or sits in a hidden file or folder.
func IsHidden(rel string) bool {
	for part := range strings.SplitSeq(rel, "/") {
		if strings.HasPrefix(part, ".") && part != ".." {
			return true
		}
	}
	return false
}

var mediaTypes = map[string]string{
	".html": htmlType, ".htm": htmlType, ".css": cssType, ".js": "text/javascript", ".mjs": "text/javascript",
	".json": "application/json", ".txt": "text/plain", ".csv": "text/csv", ".pdf": "application/pdf",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
	".bmp": "image/bmp", ".apng": "image/apng",
	".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg", ".mov": "video/quicktime",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac",
	".ogg": oggType, ".oga": oggType, ".opus": oggType,
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
}

// MediaType is a file's media type, going by its name.
func MediaType(name string) string {
	kind, ok := mediaTypes[strings.ToLower(path.Ext(name))]
	if ok {
		return kind
	}
	return "application/octet-stream"
}

func isText(kind string) bool {
	return strings.HasPrefix(kind, "text/") || kind == "application/json" || kind == "image/svg+xml"
}
