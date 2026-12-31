package snapshot

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"

	"golang.org/x/net/html"
)

const htmlType = "text/html"

// Checksum tells one page that carries its files in itself from any other.
func Checksum(page []byte) string {
	sum := sha256.Sum256(page)
	return hex.EncodeToString(sum[:])
}

// Fingerprint tells one state of a page's source from any other: its HTML, then each script, stylesheet and framed page
// the HTML names in dir, the page's folder, and what a framed page names in turn. A file the page can't get adds
// nothing, so its arrival is another state. A page that names none has its Checksum for a fingerprint.
func Fingerprint(page []byte, dir string) (string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", fmt.Errorf("open page folder: %w", err)
	}
	defer func() { _ = root.Close() }()
	sum := sha256.New()
	sum.Write(page)
	err = addSources(sum, root, page, ".", map[string]bool{})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}

// addSources adds what a page in folder dir of root names. added are the files added already, so that pages that frame
// each other end.
func addSources(sum hash.Hash, root *os.Root, page []byte, dir string, added map[string]bool) error {
	for _, ref := range sources(page) {
		rel := path.Join(dir, ref)
		if added[rel] || !filepath.IsLocal(filepath.FromSlash(rel)) || IsHidden(rel) {
			continue
		}
		added[rel] = true
		file, _, ok := OpenLocal(root, rel)
		if !ok {
			continue
		}
		data, err := io.ReadAll(file)
		_ = file.Close()
		if err != nil {
			return fmt.Errorf("read %s: %w", rel, err)
		}
		sum.Write([]byte("\x00" + rel + "\x00"))
		sum.Write(data)
		if MediaType(rel) != htmlType {
			continue
		}
		err = addSources(sum, root, data, path.Dir(rel), added)
		if err != nil {
			return err
		}
	}
	return nil
}

// sources are the scripts, stylesheets and framed pages a page names beside itself, in the order it names them.
func sources(page []byte) []string {
	var names []string
	tokens := html.NewTokenizer(bytes.NewReader(page))
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			return names
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		token := tokens.Token()
		ref, ok := sourceOf(&token)
		if !ok {
			continue
		}
		rel, ok := localPath(ref)
		if ok {
			names = append(names, rel)
		}
	}
}

func sourceOf(token *html.Token) (string, bool) {
	switch {
	case token.Data == "script":
		return attrOf(token, srcAttr)
	case token.Data == linkTag && hasRel(token, stylesheetRel):
		return attrOf(token, hrefAttr)
	case slices.Contains(frameTags, token.Data):
		ref, ok := attrOf(token, srcAttr)
		rel, isLocal := localPath(ref)
		return ref, ok && isLocal && MediaType(rel) == htmlType
	default:
		return "", false
	}
}

func attrOf(token *html.Token, key string) (string, bool) {
	for _, attr := range token.Attr {
		if attr.Key == key {
			return attr.Val, true
		}
	}
	return "", false
}

// OpenLocal opens the file at rel, a slash-separated path, inside root: what a page gets when it asks for it. A path
// that leaves root, or one that names no file, opens nothing.
func OpenLocal(root *os.Root, rel string) (*os.File, fs.FileInfo, bool) {
	file, err := root.Open(filepath.FromSlash(rel))
	if err != nil {
		return nil, nil, false
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, nil, false
	}
	return file, info, true
}
