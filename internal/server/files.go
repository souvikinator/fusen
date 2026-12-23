package server

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/souvikinator/fusen/internal/snapshot"
)

func contentType(name string) string {
	kind := snapshot.MediaType(name)
	if strings.HasPrefix(kind, "text/") {
		return kind + "; charset=utf-8"
	}
	return kind
}

func readPageFile(file string) ([]byte, error) {
	data, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, errorf(http.StatusNotFound, "file is gone: %s", file)
	}
	if err != nil {
		return nil, fmt.Errorf("read page: %w", err)
	}
	return data, nil
}

// siblingName is rel as a clean path inside a page's folder, when it names a file that may be served at all.
func siblingName(rel string) (string, bool) {
	clean := path.Clean("/" + rel)[1:]
	return clean, clean != "" && !strings.ContainsRune(clean, 0) && !snapshot.IsHidden(clean)
}

// serveSibling serves the file at name, a siblingName, from dir; os.OpenRoot keeps it inside dir.
func serveSibling(w http.ResponseWriter, dir, name string) (served bool) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	file, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		return false
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	w.Header().Set("Content-Type", contentType(name))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, file)
	return true
}

func attachment(name string) string {
	var plain strings.Builder
	for _, r := range name {
		if r < 128 && (r == '.' || r == ' ' || r == '-' || r == '_' || isAlnum(r)) {
			plain.WriteRune(r)
		} else {
			plain.WriteByte('_')
		}
	}
	var encoded strings.Builder
	for _, b := range []byte(name) {
		r := rune(b)
		if isAlnum(r) || strings.ContainsRune("-_.!~", r) {
			encoded.WriteByte(b)
		} else {
			fmt.Fprintf(&encoded, "%%%02X", b)
		}
	}
	return fmt.Sprintf(`attachment; filename=%q; filename*=UTF-8''%s`, plain.String(), encoded.String())
}

func isAlnum(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
}

func pagePath(pageID string) string { return "/p/" + url.PathEscape(pageID) + "/" }
