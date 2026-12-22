package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/souvikinator/fusen/internal/safefile"
)

// migrateLegacy moves the data from state.json and versions/ to one folder per page. The version files
// are hard-linked, not moved, and state.json is renamed rather than deleted: if `fusen update` rolls back
// to a fusen that reads the older layout, it still finds both, and the next start migrates again,
// replacing pages/ with what state.json holds.
func (s *Store) migrateLegacy(raw []byte) error {
	file := s.layout.legacyState()
	var data state
	err := json.Unmarshal(raw, &data)
	if err != nil {
		return fmt.Errorf("read %s: %w", file, err)
	}
	data.fillMissing()
	_, err = migrate(&data, steps)
	if err != nil {
		return fmt.Errorf("open %s: %w", file, err)
	}
	s.data = data
	orphans := s.data.dropOrphans()
	err = os.RemoveAll(s.layout.pagesDir())
	if err != nil {
		return fmt.Errorf("replace the pages: %w", err)
	}
	lost, err := s.linkVersions()
	if err != nil {
		return err
	}
	err = s.save(slices.Collect(maps.Keys(s.data.Pages)))
	if err != nil {
		return fmt.Errorf("save the migrated pages: %w", err)
	}
	err = os.Remove(file + ".bak")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove the backup of %s: %w", file, err)
	}
	err = os.Rename(file, file+".migrated")
	if err != nil {
		return fmt.Errorf("set aside %s: %w", file, err)
	}
	if orphans > 0 {
		lost = append(lost, fmt.Sprintf("%d records of pages that no longer exist stayed behind in %s.migrated", orphans, file))
	}
	s.recovered = strings.Join(lost, "; ")
	return nil
}

// linkVersions puts each version file in its page's versions folder and keeps only the file's name.
// A version whose file is gone from versions/ is dropped, and lost says which; any other failure stops the migration.
func (s *Store) linkVersions() (lost []string, err error) {
	for id, version := range s.data.Versions {
		name := filepath.Base(version.File)
		err = os.MkdirAll(s.layout.versionsDir(version.PageID), safefile.PrivateDir)
		if err != nil {
			return nil, fmt.Errorf("make the versions folder of page %s: %w", version.PageID, err)
		}
		from := filepath.Join(s.layout.legacyVersionsDir(version.PageID), name)
		err = os.Link(from, filepath.Join(s.layout.versionsDir(version.PageID), name))
		if errors.Is(err, fs.ErrNotExist) {
			delete(s.data.Versions, id)
			lost = append(lost, fmt.Sprintf("version %d of page %s had no file in %s and was dropped", version.Number, version.PageID, s.layout.legacyVersionsDir(version.PageID)))
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("link version %d of page %s into its folder (fusen never copies a version): %w", version.Number, version.PageID, err)
		}
		version.File = name
	}
	slices.Sort(lost)
	return lost, nil
}
