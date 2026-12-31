package store

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/souvikinator/fusen/internal/inside"
	"github.com/souvikinator/fusen/internal/safefile"
)

// Where the saved data lives under fusen's home:
//
//	pages/<page-id>/page.json               the page, its comments, their places, links and version records
//	pages/<page-id>/versions/v-*.html       the published copies
//	pages/<page-id>/readings/<sha256>.json  the page's text as places lie in it
const (
	pagesName    = "pages"
	pageFileName = "page.json"
	versionsName = "versions"
	readingsName = "readings"
)

type layout struct{ home string }

// PagesDir is the folder that holds one folder per page.
func PagesDir(home string) string { return layout{home}.pagesDir() }

func (l layout) pagesDir() string { return filepath.Join(l.home, pagesName) }

func (l layout) pageDir(pageID string) string { return filepath.Join(l.pagesDir(), pageID) }

func (l layout) pageFile(pageID string) string { return filepath.Join(l.pageDir(pageID), pageFileName) }

func (l layout) versionsDir(pageID string) string {
	return filepath.Join(l.pageDir(pageID), versionsName)
}

func (l layout) versionFile(v Version) string { return filepath.Join(l.versionsDir(v.PageID), v.File) }

func (l layout) readingsDir(pageID string) string {
	return filepath.Join(l.pageDir(pageID), readingsName)
}

func readingFileName(id string) string { return id + ".json" }

// writeReading saves a page's reading under the sha256 of its compacted JSON, unless it is there already, and returns
// that id.
func (l layout) writeReading(pageID string, reading []byte) (string, error) {
	var compacted bytes.Buffer
	err := json.Compact(&compacted, reading)
	if err != nil {
		return "", fmt.Errorf("save reading: %w", err)
	}
	sum := sha256.Sum256(compacted.Bytes())
	id := hex.EncodeToString(sum[:])
	err = inside.MkdirAll(l.pagesDir(), filepath.Join(pageID, readingsName), safefile.PrivateDir)
	if err != nil {
		return "", fmt.Errorf("save reading: %w", err)
	}
	file := filepath.Join(l.readingsDir(pageID), readingFileName(id))
	_, err = os.Stat(file)
	if err == nil {
		return id, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("save reading: %w", err)
	}
	err = safefile.Write(file, compacted.Bytes(), safefile.PrivateFile)
	if err != nil {
		return "", fmt.Errorf("save reading: %w", err)
	}
	return id, nil
}

// writeSnapshot saves html as a new file in the page's versions folder and returns its name.
func (l layout) writeSnapshot(pageID string, html []byte) (string, error) {
	err := inside.MkdirAll(l.pagesDir(), filepath.Join(pageID, versionsName), safefile.PrivateDir)
	if err != nil {
		return "", fmt.Errorf("save version: %w", err)
	}
	file, err := os.CreateTemp(l.versionsDir(pageID), "v-*.html")
	if err != nil {
		return "", fmt.Errorf("save version: %w", err)
	}
	_, writeErr := file.Write(html)
	syncErr := file.Sync()
	closeErr := file.Close()
	err = errors.Join(writeErr, syncErr, closeErr)
	if err != nil {
		return "", fmt.Errorf("save version: %w", errors.Join(err, inside.Remove(l.versionsDir(pageID), file.Name())))
	}
	return filepath.Base(file.Name()), nil
}

// removeSnapshots deletes the named files from the page's versions folder.
func (l layout) removeSnapshots(pageID string, names ...string) error {
	var failed error
	for _, name := range names {
		failed = errors.Join(failed, inside.Remove(l.versionsDir(pageID), name))
	}
	return failed
}
