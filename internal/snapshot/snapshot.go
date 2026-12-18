// Package snapshot freezes a page and its local files into one self-contained HTML file.
package snapshot

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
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
	HTML     []byte   `json:"-"`
	Checksum string   `json:"checksum"`
	Bytes    int      `json:"bytes"`
	Inlined  []string `json:"inlined"`
	Skipped  []string `json:"skipped"`
	Secrets  []string `json:"secrets"`
}

const (
	srcAttr  = "src"
	hrefAttr = "href"
	cssType  = "text/css"
	jsType   = "text/javascript"
	oggType  = "audio/ogg"

	srcsetAttr = "srcset"
	styleTag   = "style"
	scriptTag  = "script"
)

var inlinable = map[string][]string{
	"img":     {srcAttr},
	"source":  {srcAttr},
	"video":   {srcAttr, "poster"},
	"audio":   {srcAttr},
	scriptTag: {srcAttr},
	"link":    {hrefAttr},
	"input":   {srcAttr},
	"image":   {hrefAttr, "xlink:href"},
}

var addresses = map[string][]string{
	"a":      {hrefAttr},
	"iframe": {srcAttr},
	"frame":  {srcAttr},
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
	sum := sha256.Sum256(out)
	return Result{
		HTML: out, Checksum: hex.EncodeToString(sum[:]), Bytes: len(out),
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
	inside := ""
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			if errors.Is(tokens.Err(), io.EOF) {
				return out.Bytes(), nil
			}
			return nil, fmt.Errorf("read page: %w", tokens.Err())
		}
		rendered, opens, err := b.token(tokens, kind, inside)
		if err != nil {
			return nil, err
		}
		out.Write(rendered)
		inside = opens
	}
}

func (b *builder) token(tokens *html.Tokenizer, kind html.TokenType, inside string) (rendered []byte, opens string, err error) {
	raw := bytes.Clone(tokens.Raw())
	switch {
	case kind == html.TextToken && inside == styleTag:
		css, err := b.inlineCSS(raw, "")
		return css, "", err
	case kind == html.TextToken && inside == scriptTag:
		b.scanScript("a <script> in the page", "", raw)
		return raw, "", nil
	case kind == html.StartTagToken, kind == html.SelfClosingTagToken:
		token := tokens.Token()
		if kind == html.StartTagToken && (token.Data == styleTag || token.Data == scriptTag) {
			opens = token.Data
		}
		changed, err := b.inlineTag(&token)
		if err != nil || !changed {
			return raw, opens, err
		}
		return []byte(token.String()), opens, nil
	default:
		return raw, "", nil
	}
}

func (b *builder) inlineTag(token *html.Token) (bool, error) {
	attrs := inlinable[token.Data]
	if token.Data == "link" && !isInlinableLink(token) {
		attrs = nil
	}
	changed := false
	for i := range token.Attr {
		attr := &token.Attr[i]
		value, err := b.inlineAttr(token.Data, attrs, attr)
		if err != nil {
			return false, err
		}
		if value != attr.Val {
			attr.Val = value
			changed = true
		}
	}
	kept := slices.DeleteFunc(token.Attr, func(attr html.Attribute) bool { return attr.Key == srcsetAttr && attr.Val == "" })
	if len(kept) != len(token.Attr) {
		token.Attr = kept
		changed = true
	}
	return changed, nil
}

func (b *builder) inlineAttr(tag string, attrs []string, attr *html.Attribute) (string, error) {
	switch {
	case slices.Contains(attrs, attr.Key):
		inlined, err := b.dataURL(attr.Val, "")
		return cmp.Or(inlined, attr.Val), err
	case attr.Key == srcsetAttr && (tag == "img" || tag == "source"):
		return b.inlineSrcset(attr.Val)
	case attr.Key == styleTag && strings.Contains(attr.Val, "url("):
		css, err := b.inlineCSS([]byte(attr.Val), "")
		return string(css), err
	default:
		b.noteAddress(tag, attr)
		return attr.Val, nil
	}
}

// inlineSrcset returns "" when one of its images stays out, so the tag drops the srcset and shows its src.
func (b *builder) inlineSrcset(srcset string) (string, error) {
	candidates := parseSrcset(srcset)
	local := false
	for i, candidate := range candidates {
		_, ok := localPath(candidate.url)
		if !ok {
			continue
		}
		local = true
		inlined, err := b.dataURL(candidate.url, "")
		if err != nil || inlined == "" {
			return "", err
		}
		candidates[i].url = inlined
	}
	if !local {
		return srcset, nil
	}
	parts := make([]string, len(candidates))
	for i, candidate := range candidates {
		parts[i] = strings.TrimSpace(candidate.url + " " + candidate.descriptor)
	}
	return strings.Join(parts, ", "), nil
}

type srcsetCandidate struct{ url, descriptor string }

// parseSrcset splits like browsers do: a URL runs to the next space, so data: URLs keep their commas.
func parseSrcset(srcset string) []srcsetCandidate {
	var candidates []srcsetCandidate
	rest := srcset
	for {
		rest = strings.TrimLeft(rest, " \t\n\r\f,")
		if rest == "" {
			return candidates
		}
		end := strings.IndexAny(rest, " \t\n\r\f")
		if end < 0 {
			end = len(rest)
		}
		address := rest[:end]
		rest = rest[end:]
		if strings.HasSuffix(address, ",") {
			candidates = append(candidates, srcsetCandidate{url: strings.TrimRight(address, ",")})
			continue
		}
		descriptor, after, _ := strings.Cut(rest, ",")
		rest = after
		candidates = append(candidates, srcsetCandidate{url: address, descriptor: strings.TrimSpace(descriptor)})
	}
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

func isInlinableLink(token *html.Token) bool {
	for _, attr := range token.Attr {
		if attr.Key != "rel" {
			continue
		}
		for rel := range strings.FieldsSeq(strings.ToLower(attr.Val)) {
			if rel == "stylesheet" || rel == "icon" || rel == "apple-touch-icon" {
				return true
			}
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
	rooted, ok := rootedPath(ref)
	if ok {
		b.skip(rooted + ": starts with /, so it isn't in the page's folder; use a path relative to the page")
		return "", nil
	}
	rel, ok := localPath(ref)
	if !ok {
		return "", nil
	}
	rel = path.Join(dir, rel)
	if rel == ".." || strings.HasPrefix(rel, "../") {
		b.skip(rel + ": is outside the page's folder, so it's never published")
		return "", nil
	}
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
	if kind == jsType {
		b.scanScript(rel, path.Dir(rel), data)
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

// filePath is the path in ref when ref points at a file on the same site.
func filePath(ref string) (string, bool) {
	parsed, err := url.Parse(strings.TrimSpace(ref))
	if err != nil || parsed.Scheme != "" || parsed.Host != "" || parsed.Path == "" {
		return "", false
	}
	return parsed.Path, true
}

func rootedPath(ref string) (string, bool) {
	file, ok := filePath(ref)
	return file, ok && strings.HasPrefix(file, "/")
}

func localPath(ref string) (string, bool) {
	file, ok := filePath(ref)
	if !ok || strings.HasPrefix(file, "/") {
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
	".html": "text/html", ".htm": "text/html", ".css": cssType, ".js": jsType, ".mjs": jsType,
	".json": "application/json", ".txt": "text/plain", ".csv": "text/csv", ".pdf": "application/pdf",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
	".bmp": "image/bmp", ".apng": "image/apng",
	".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg", ".mov": "video/quicktime",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": oggType,
	".oga": oggType, ".opus": oggType, ".flac": "audio/flac",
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
