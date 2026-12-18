// Package watch polls the files behind pages so open pages reload when they change.
package watch

import (
	"context"
	"maps"
	"os"
	"sync"
	"time"
)

const interval = 250 * time.Millisecond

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

// Poller watches files by key; it is safe for concurrent use.
type Poller struct {
	onChange func(key string)

	mu      sync.Mutex
	watched map[string]target
}

type target struct {
	path string
	seen fingerprint
}

// New returns a Poller that calls onChange(key) when a watched file changes.
func New(onChange func(key string)) *Poller {
	return &Poller{onChange: onChange, watched: map[string]target{}}
}

// Watch starts watching path under key, keeping its baseline if it already watches path.
func (p *Poller) Watch(key, path string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.watched[key].path == path {
		return
	}
	p.watched[key] = target{path: path, seen: stat(path)}
}

// Forget stops watching key.
func (p *Poller) Forget(key string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.watched, key)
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

func (p *Poller) changed() []string {
	p.mu.Lock()
	all := maps.Clone(p.watched)
	p.mu.Unlock()

	var keys []string
	for key, each := range all {
		current := stat(each.path)
		p.mu.Lock()
		now, stillWatched := p.watched[key]
		if stillWatched && now.path == each.path && !current.same(now.seen) {
			p.watched[key] = target{path: now.path, seen: current}
			keys = append(keys, key)
		}
		p.mu.Unlock()
	}
	return keys
}
