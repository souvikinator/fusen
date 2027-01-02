package store

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/inside"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/signal"
)

// Errors the store returns.
var (
	ErrNoPage        = errors.New("no such page")
	ErrNoComment     = errors.New("no such comment")
	ErrBadParent     = errors.New("bad parent")
	ErrNotAsker      = errors.New("only the owner asks the agent")
	ErrNotYours      = errors.New("not your comment")
	ErrWithdrawn     = errors.New("this comment was deleted already")
	ErrCommentExists = errors.New("a comment with this id exists already")
	ErrNotUnanswered = errors.New("the agent has not left this question unanswered")
	ErrPlaceOnReply  = errors.New("a reply has no place of its own")
	ErrNoReading     = errors.New("no such reading")
	ErrNoSource      = errors.New("no such source")
	ErrNoPhoto       = errors.New("no such photo")
	ErrNoPhotoHere   = errors.New("this message takes no photo")
	ErrPhotoTaken    = errors.New("this message has a photo already")
	// ErrNewerFormat means a page file was saved by a newer fusen; Open leaves it alone.
	ErrNewerFormat = errors.New("a page file was saved by a newer fusen: update fusen")
)

const idBytes = 4

type state struct {
	Format     int
	Pages      map[string]*Page
	Comments   map[string]*Comment
	Versions   map[string]*Version
	Shares     map[string]*Share
	Gists      map[string]*Gist
	Cloudflare map[string]*Cloudflare
	// Places and CopyPlaces map a page to its comments' places by comment id: on the page as its file is now, and on
	// its published copy.
	Places     map[string]map[string]Place
	CopyPlaces map[string]map[string]Place

	last time.Time
}

func (d *state) now() Time {
	current := Now()
	if !current.After(d.last) {
		current = Time{d.last.Add(time.Millisecond)}
	}
	d.last = current.Time
	return current
}

func newState(format int) state {
	return state{
		Format:     format,
		Pages:      map[string]*Page{},
		Comments:   map[string]*Comment{},
		Versions:   map[string]*Version{},
		Shares:     map[string]*Share{},
		Gists:      map[string]*Gist{},
		Cloudflare: map[string]*Cloudflare{},
		Places:     map[string]map[string]Place{},
		CopyPlaces: map[string]map[string]Place{},
	}
}

// Store is safe for concurrent use; readers get copies it never writes through.
type Store struct {
	layout    layout
	onChange  func(pageID string)
	changed   *signal.Broadcast
	steps     []step
	recovered string

	mu    sync.Mutex
	data  state
	saved map[string][]byte // what each page's page.json holds
}

// Open loads or creates the store under home, upgrading old formats.
func Open(home string, onChange func(pageID string)) (*Store, error) {
	return openWith(home, onChange, steps)
}

func openWith(home string, onChange func(pageID string), steps []step) (*Store, error) {
	if onChange == nil {
		onChange = func(string) {}
	}
	s := &Store{
		layout: layout{home}, onChange: onChange, changed: signal.New(), steps: steps, data: newState(formatAfter(steps)),
		saved: map[string][]byte{},
	}
	err := s.loadPages()
	if err != nil {
		return nil, err
	}
	return s, nil
}

// Recovered says what Open had to set aside to get going, if anything.
func (s *Store) Recovered() string { return s.recovered }

func (s *Store) loadPages() error {
	entries, err := os.ReadDir(s.layout.pagesDir())
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read the pages: %w", err)
	}
	var notes []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		note, loadErr := s.loadPage(entry.Name())
		if loadErr != nil {
			return loadErr
		}
		if note != "" {
			notes = append(notes, note)
		}
	}
	s.recovered = strings.Join(notes, "; ")
	if migrate(&s.data, s.steps) {
		err = s.save(slices.Collect(maps.Keys(s.data.Pages)))
		if err != nil {
			return fmt.Errorf("save the upgraded pages: %w", err)
		}
	}
	return nil
}

// loadPage adds the page in a folder to the state, which then takes the oldest format any page has, so
// that the upgrade steps run for it. A folder without a page file is not a page. An unreadable page
// file is set aside, and note says so.
func (s *Store) loadPage(pageID string) (note string, err error) {
	raw, exists, err := safefile.Read(s.layout.pageFile(pageID))
	if err != nil || !exists {
		return "", err
	}
	file, err := decodePage(raw, pageID, formatAfter(s.steps))
	if errors.Is(err, errUnreadable) {
		return setAside(s.layout.pageFile(pageID), err)
	}
	if err != nil {
		return "", err
	}
	s.data.addPage(&file)
	s.saved[pageID] = raw
	s.data.Format = min(s.data.Format, file.Format)
	return "", nil
}

func setAside(file string, problem error) (string, error) {
	aside := fmt.Sprintf("%s.broken-%d", file, time.Now().Unix())
	err := os.Rename(file, aside)
	if err != nil {
		return "", fmt.Errorf("set aside %s: %w", file, err)
	}
	return fmt.Sprintf("%v; moved it to %s", problem, aside), nil
}

// Changed returns a channel that closes on the next change. Take it before reading the state.
func (s *Store) Changed() <-chan struct{} { return s.changed.Wait() }

func pagesOf(d *state) map[string]*Page { return d.Pages }

func commentsOf(d *state) map[string]*Comment { return d.Comments }

func gistsOf(d *state) map[string]*Gist { return d.Gists }

func cloudflareOf(d *state) map[string]*Cloudflare { return d.Cloudflare }

// matchSecret reads every record and compares in constant time, so timing doesn't leak how close a guess was.
func matchSecret[T any](records map[string]*T, secretOf func(*T) string, given string) *T {
	var match *T
	for _, record := range records {
		if subtle.ConstantTimeCompare([]byte(secretOf(record)), []byte(given)) == 1 {
			match = record
		}
	}
	return match
}

func lookup[T any](s *Store, table func(*state) map[string]*T, id string) (T, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record := table(&s.data)[id]
	if record == nil {
		var none T
		return none, false
	}
	return *record, true
}

func forget[T any](s *Store, table func(*state) map[string]*T, pageID string) error {
	return s.write(func(d *state) ([]string, error) {
		if table(d)[pageID] == nil {
			return nil, nil
		}
		delete(table(d), pageID)
		return []string{pageID}, nil
	})
}

// write runs fn on the state and saves the pages it touched; fn must return every page it changed,
// because only those are written to disk.
func (s *Store) write(fn func(d *state) (touched []string, err error)) error {
	touched, err := s.apply(fn)
	if err != nil {
		return err
	}
	if len(touched) > 0 {
		s.changed.Notify()
		for _, pageID := range touched {
			s.onChange(pageID)
		}
	}
	return nil
}

func (s *Store) apply(fn func(d *state) (touched []string, err error)) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	touched, err := fn(&s.data)
	if err != nil || len(touched) == 0 {
		return nil, err
	}
	touched = unique(touched)
	err = s.save(touched)
	if err != nil {
		return nil, err
	}
	return touched, nil
}

// save writes the pages to disk, each in its own file. A page that cannot be saved goes back to what
// its file holds, so that memory and disk agree; the pages that were saved stay as they are.
func (s *Store) save(pageIDs []string) error {
	var failed error
	var unsaved []string
	for _, pageID := range pageIDs {
		err := s.savePage(pageID)
		if err != nil {
			failed = errors.Join(failed, err)
			unsaved = append(unsaved, pageID)
		}
	}
	if failed == nil {
		return nil
	}
	return errors.Join(failed, s.restore(unsaved))
}

// savePage writes a page's file, or deletes the page's folder if the state no longer has the page.
// Only the folder of a page that was loaded or saved is deleted, so a name never reaches the disk unchecked.
func (s *Store) savePage(pageID string) error {
	if s.data.Pages[pageID] == nil {
		_, known := s.saved[pageID]
		if !known {
			return nil
		}
		err := inside.RemoveAll(s.layout.pagesDir(), pageID)
		if err != nil {
			return fmt.Errorf("remove page %s: %w", pageID, err)
		}
		delete(s.saved, pageID)
		return nil
	}
	file := s.data.pageFile(pageID)
	raw, err := encodePage(&file)
	if err != nil {
		return err
	}
	err = os.MkdirAll(s.layout.pageDir(pageID), safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("save page %s: %w", pageID, err)
	}
	err = safefile.Write(s.layout.pageFile(pageID), raw, safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("save page %s: %w", pageID, err)
	}
	s.saved[pageID] = raw
	return nil
}

func (s *Store) restore(pageIDs []string) error {
	var failed error
	for _, pageID := range pageIDs {
		s.data.dropPage(pageID)
		raw, saved := s.saved[pageID]
		if !saved {
			continue
		}
		file, err := decodePage(raw, pageID, formatAfter(s.steps))
		if err != nil {
			failed = errors.Join(failed, fmt.Errorf("undo the unsaved change to page %s: %w", pageID, err))
			continue
		}
		s.data.addPage(&file)
	}
	return failed
}

func newID(prefix string, taken func(string) bool) string {
	for {
		buf := make([]byte, idBytes)
		// Since Go 1.24 rand.Read never returns an error.
		_, _ = rand.Read(buf)
		id := prefix + "_" + hex.EncodeToString(buf)
		if !taken(id) {
			return id
		}
	}
}

func unique(ids []string) []string {
	seen := make(map[string]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}
