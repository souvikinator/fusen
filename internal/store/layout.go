package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/souvikinator/fusen/internal/inside"
	"github.com/souvikinator/fusen/internal/safefile"
)

// Where the saved data lives under fusen's home:
//
//	pages/<page-id>/page.json         the page, its comments, links and version records
//	pages/<page-id>/versions/v-*.html the published copies
//
// The older layout, read only to migrate from it, was state.json and versions/<page-id>/.
const (
	pagesName       = "pages"
	pageFileName    = "page.json"
	versionsName    = "versions"
	legacyStateName = "state.json"
)

type layout struct{ home string }

// PagesDir is the folder that holds one folder per page.
func PagesDir(home string) string { return layout{home}.pagesDir() }

// LegacyStateFile is where the older layout kept every page; while it exists, Open migrates from it.
func LegacyStateFile(home string) string { return layout{home}.legacyState() }

func (l layout) pagesDir() string { return filepath.Join(l.home, pagesName) }

func (l layout) pageDir(pageID string) string { return filepath.Join(l.pagesDir(), pageID) }

func (l layout) pageFile(pageID string) string { return filepath.Join(l.pageDir(pageID), pageFileName) }

func (l layout) versionsDir(pageID string) string {
	return filepath.Join(l.pageDir(pageID), versionsName)
}

func (l layout) versionFile(v Version) string { return filepath.Join(l.versionsDir(v.PageID), v.File) }

func (l layout) legacyState() string { return filepath.Join(l.home, legacyStateName) }

func (l layout) legacyVersionsDir(pageID string) string {
	return filepath.Join(l.home, versionsName, pageID)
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
