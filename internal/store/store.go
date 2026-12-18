package store

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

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
	// ErrNewerFormat means the state file was saved by a newer fusen; Open leaves it alone.
	ErrNewerFormat = errors.New("the state file was saved by a newer fusen: update fusen")
)

const idBytes = 4

type state struct {
	Format     int                    `json:"format"`
	Pages      map[string]*Page       `json:"pages"`
	Comments   map[string]*Comment    `json:"comments"`
	Versions   map[string]*Version    `json:"versions,omitempty"`
	Shares     map[string]*Share      `json:"shares,omitempty"`
	Gists      map[string]*Gist       `json:"gists,omitempty"`
	Cloudflare map[string]*Cloudflare `json:"cloudflare,omitempty"`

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

func (d *state) fillMissing() {
	if d.Pages == nil {
		d.Pages = map[string]*Page{}
	}
	if d.Comments == nil {
		d.Comments = map[string]*Comment{}
	}
	if d.Versions == nil {
		d.Versions = map[string]*Version{}
	}
	if d.Shares == nil {
		d.Shares = map[string]*Share{}
	}
	if d.Gists == nil {
		d.Gists = map[string]*Gist{}
	}
	if d.Cloudflare == nil {
		d.Cloudflare = map[string]*Cloudflare{}
	}
}

// Store is safe for concurrent use; readers get copies it never writes through.
type Store struct {
	file      string
	onChange  func(pageID string)
	changed   *signal.Broadcast
	recovered string

	mu    sync.Mutex
	data  state
	saved []byte
}

// Open loads or creates the store, upgrading old formats and falling back to the backup.
func Open(file string, onChange func(pageID string)) (*Store, error) {
	data, recovered, err := load(file)
	if err != nil {
		return nil, err
	}
	data.fillMissing()
	migrated, err := migrate(&data, steps)
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", file, err)
	}
	saved, err := encode(&data)
	if err != nil {
		return nil, err
	}
	if recovered != "" {
		err = safefile.Write(file, saved, safefile.PrivateFile)
		if err != nil {
			return nil, fmt.Errorf("save the recovered state: %w", err)
		}
	}
	if onChange == nil {
		onChange = func(string) {}
	}
	s := &Store{
		file: file, onChange: onChange, changed: signal.New(), recovered: recovered, data: data, saved: saved,
	}
	if migrated && recovered == "" {
		err = s.save()
		if err != nil {
			return nil, fmt.Errorf("save the migrated state: %w", err)
		}
	}
	return s, nil
}

// Recovered says how Open got past an unreadable state file, if it had to.
func (s *Store) Recovered() string { return s.recovered }

func load(file string) (data state, note string, err error) {
	data, err = readState(file)
	switch {
	case err == nil:
		return data, "", nil
	case errors.Is(err, fs.ErrNotExist):
		return newState(), "", nil
	case !errors.Is(err, errUnreadable):
		return state{}, "", err
	}
	note, err = setAside(file, err)
	if err != nil {
		return state{}, "", err
	}
	data, err = readState(backupOf(file))
	switch {
	case err == nil:
		return data, note + "; loaded the backup from before the last save", nil
	case errors.Is(err, fs.ErrNotExist):
		return newState(), note + "; there was no backup, so fusen starts empty", nil
	case !errors.Is(err, errUnreadable):
		return state{}, "", err
	}
	backupNote, err := setAside(backupOf(file), err)
	if err != nil {
		return state{}, "", err
	}
	return newState(), note + "; " + backupNote + "; fusen starts empty", nil
}

var errUnreadable = errors.New("state file is unreadable")

func readState(file string) (state, error) {
	raw, err := os.ReadFile(file)
	if err != nil {
		return state{}, fmt.Errorf("read state: %w", err)
	}
	var data state
	err = json.Unmarshal(raw, &data)
	if err != nil {
		return state{}, fmt.Errorf("%w (%s: %w)", errUnreadable, file, err)
	}
	return data, nil
}

func setAside(file string, problem error) (string, error) {
	aside := fmt.Sprintf("%s.broken-%d", file, time.Now().Unix())
	err := os.Rename(file, aside)
	if err != nil {
		return "", fmt.Errorf("set aside %s: %w", file, err)
	}
	return fmt.Sprintf("%v; moved it to %s", problem, aside), nil
}

func backupOf(file string) string { return file + ".bak" }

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

func remember[T any](s *Store, table func(*state) map[string]*T, pageID string, record *T, stamp func(Time)) error {
	return s.write(func(d *state) ([]string, error) {
		if d.Pages[pageID] == nil {
			return nil, ErrNoPage
		}
		stamp(d.now())
		table(d)[pageID] = record
		return []string{pageID}, nil
	})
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

func (s *Store) write(fn func(d *state) (touched []string, err error)) error {
	touched, err := s.apply(fn)
	if err != nil {
		return err
	}
	if len(touched) > 0 {
		s.changed.Notify()
		for _, pageID := range unique(touched) {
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
	err = s.save()
	if err != nil {
		return nil, errors.Join(err, s.undo())
	}
	return touched, nil
}

func (s *Store) save() error {
	raw, err := encode(&s.data)
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.file)
	err = os.MkdirAll(dir, safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("save state: %w", err)
	}
	err = keepBackup(s.file)
	if err != nil {
		return fmt.Errorf("save state: %w", err)
	}
	err = safefile.Write(s.file, raw, safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("save state: %w", err)
	}
	s.saved = raw
	return nil
}

func (s *Store) undo() error {
	var before state
	err := json.Unmarshal(s.saved, &before)
	if err != nil {
		return fmt.Errorf("undo the unsaved change: %w", err)
	}
	before.fillMissing()
	before.last = s.data.last
	s.data = before
	return nil
}

func encode(d *state) ([]byte, error) {
	raw, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode state: %w", err)
	}
	return raw, nil
}

func keepBackup(file string) error {
	backup := backupOf(file)
	err := os.Remove(backup)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("drop the last backup: %w", err)
	}
	err = os.Link(file, backup)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("keep a backup: %w", err)
	}
	return nil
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
