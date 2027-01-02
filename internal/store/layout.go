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
//	pages/<page-id>/photos/<sha256>         the images of comments' photos
//	pages/<page-id>/sources/<source>.html   the page's file in a state that places name
const (
	pagesName    = "pages"
	pageFileName = "page.json"
	versionsName = "versions"
	readingsName = "readings"
	photosName   = "photos"
	sourcesName  = "sources"
)

// A blobKind is a folder of a page whose files are named by a sha256 and never change: that of what they hold, and for
// a source that of the state of the page's source.
type blobKind struct{ folder, suffix string }

var (
	readingBlobs = blobKind{folder: readingsName, suffix: ".json"}
	photoBlobs   = blobKind{folder: photosName}
	sourceBlobs  = blobKind{folder: sourcesName, suffix: ".html"}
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

func (l layout) blobDir(pageID string, kind blobKind) string {
	return filepath.Join(l.pageDir(pageID), kind.folder)
}

// writeReading saves a page's reading as compacted JSON and returns its id.
func (l layout) writeReading(pageID string, reading []byte) (string, error) {
	var compacted bytes.Buffer
	err := json.Compact(&compacted, reading)
	if err != nil {
		return "", fmt.Errorf("save reading: %w", err)
	}
	return l.writeBlob(pageID, readingBlobs, compacted.Bytes())
}

// writeBlob saves data under its sha256, unless it is there already, and returns that id.
func (l layout) writeBlob(pageID string, kind blobKind, data []byte) (string, error) {
	sum := sha256.Sum256(data)
	id := hex.EncodeToString(sum[:])
	return id, l.writeOnce(pageID, kind, id, data)
}

// writeOnce saves data as id, unless there is a file of that name already.
func (l layout) writeOnce(pageID string, kind blobKind, id string, data []byte) error {
	err := inside.MkdirAll(l.pagesDir(), filepath.Join(pageID, kind.folder), safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("save in %s: %w", kind.folder, err)
	}
	file := filepath.Join(l.blobDir(pageID, kind), id+kind.suffix)
	_, err = os.Stat(file)
	if err == nil {
		return nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("save in %s: %w", kind.folder, err)
	}
	err = safefile.Write(file, data, safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("save in %s: %w", kind.folder, err)
	}
	return nil
}

// readBlob is what was saved under id; missing is the error when nothing was.
func (l layout) readBlob(pageID string, kind blobKind, id string, missing error) ([]byte, error) {
	sum, err := hex.DecodeString(id)
	if err != nil || len(sum) != sha256.Size {
		return nil, missing
	}
	data, err := inside.ReadFile(l.blobDir(pageID, kind), id+kind.suffix)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, missing
	}
	if err != nil {
		return nil, fmt.Errorf("read from %s: %w", kind.folder, err)
	}
	return data, nil
}

// dropBlobs removes the files of this kind that used doesn't name.
func (l layout) dropBlobs(pageID string, kind blobKind, used map[string]bool) error {
	dir := l.blobDir(pageID, kind)
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read the %s: %w", kind.folder, err)
	}
	var failed error
	for _, entry := range entries {
		if !used[entry.Name()] {
			failed = errors.Join(failed, inside.Remove(dir, entry.Name()))
		}
	}
	return failed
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
