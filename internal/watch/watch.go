// Package watch polls the files behind pages so open pages reload when they change.
package watch

import (
	"context"
	"fmt"
	"maps"
	"os"
	"slices"
	"sync"
	"time"
)

const interval = 250 * time.Millisecond

// MaxFiles is the most files watched for one page: more than a page loads, and a bound on a page that asks for many
// made-up names.
const MaxFiles = 1000

// ErrTooManyFiles means a page has MaxFiles files watched already.
var ErrTooManyFiles = fmt.Errorf("the page has %d files watched already", MaxFiles)

type fingerprint struct {
	modTime time.Time
	size    int64
	exists  bool
}

func (f fingerprint) same(other fingerprint) bool {
	return f.exists == other.exists && f.size == other.size && f.modTime.Equal(other.modTime)
}

func stat(path string) fingerprint {
	info, err := os.Stat(path)
	if err != nil {
		return fingerprint{}
	}
	return fingerprint{modTime: info.ModTime(), size: info.Size(), exists: true}
}

// Poller watches the files behind pages, by page key; it is safe for concurrent use.
type Poller struct {
	onChange func(key string)

	mu    sync.Mutex
	pages map[string]*page
}

// page is the files one page uses, each as it was when last checked, and whether they are polled now.
type page struct {
	seen     map[string]fingerprint
	isPolled bool
}

// New returns a Poller that calls onChange(key) when a file of a polled page changes.
func New(onChange func(key string)) *Poller {
	return &Poller{onChange: onChange, pages: map[string]*page{}}
}

// pageOf needs p.mu held.
func (p *Poller) pageOf(key string) *page {
	found, ok := p.pages[key]
	if !ok {
		found = &page{seen: map[string]fingerprint{}}
		p.pages[key] = found
	}
	return found
}

// Start polls key's files, the page's own file among them. When polling starts again after a Stop, every file is
// checked afresh, so what changed while nobody looked isn't news; a page polled already keeps what it has seen.
func (p *Poller) Start(key, file string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	found := p.pageOf(key)
	_, isKnown := found.seen[file]
	if !isKnown {
		found.seen[file] = stat(file)
	}
	if found.isPolled {
		return
	}
	for path := range found.seen {
		found.seen[path] = stat(path)
	}
	found.isPolled = true
}

// Use adds a file key's page loaded, or asked for and didn't find, so its change, or its arrival, counts as a change of
// the page.
func (p *Poller) Use(key, path string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	found := p.pageOf(key)
	_, isKnown := found.seen[path]
	if isKnown {
		return nil
	}
	if len(found.seen) >= MaxFiles {
		return ErrTooManyFiles
	}
	found.seen[path] = stat(path)
	return nil
}

// Stop pauses polling key's files and keeps the list, for when someone views the page again.
func (p *Poller) Stop(key string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	found, ok := p.pages[key]
	if ok {
		found.isPolled = false
	}
}

// Forget drops key and its files.
func (p *Poller) Forget(key string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.pages, key)
}

// Run checks the files every interval until ctx ends.
func (p *Poller) Run(ctx context.Context) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for _, key := range p.changed() {
				p.onChange(key)
			}
		}
	}
}

type check struct {
	key, path string
	was       fingerprint
}

func (p *Poller) checks() []check {
	p.mu.Lock()
	defer p.mu.Unlock()
	var all []check
	for key, found := range p.pages {
		if !found.isPolled {
			continue
		}
		for path, was := range found.seen {
			all = append(all, check{key: key, path: path, was: was})
		}
	}
	return all
}

// changed stats the files without holding the lock, then keeps what it saw only where nothing moved meanwhile.
func (p *Poller) changed() []string {
	keys := map[string]struct{}{}
	for _, each := range p.checks() {
		now := stat(each.path)
		if now.same(each.was) {
			continue
		}
		p.mu.Lock()
		found, ok := p.pages[each.key]
		if ok && found.isPolled && found.seen[each.path].same(each.was) {
			found.seen[each.path] = now
			keys[each.key] = struct{}{}
		}
		p.mu.Unlock()
	}
	return slices.Sorted(maps.Keys(keys))
}
