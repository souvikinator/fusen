package server

import (
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/config"
)

const limiterWindow = time.Minute

type limiter struct {
	mu      sync.Mutex
	windows map[string]*window
}

type window struct {
	start time.Time
	count int
}

func newLimiter() *limiter {
	return &limiter{windows: map[string]*window{}}
}

type bucket struct {
	key       string
	perMinute int
}

func writeBuckets(pageID, guestID string, limits config.Limits) []bucket {
	return []bucket{
		{key: "page/" + pageID, perMinute: limits.CommentsPerMinute},
		{key: "guest/" + pageID + "/" + guestID, perMinute: limits.CommentsPerGuestPerMinute},
	}
}

func (l *limiter) allow(now time.Time, buckets ...bucket) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.forgetOld(now)
	for _, b := range buckets {
		current := l.windows[b.key]
		if current == nil {
			current = &window{start: now}
			l.windows[b.key] = current
		}
		if current.count >= b.perMinute {
			return false
		}
	}
	for _, b := range buckets {
		l.windows[b.key].count++
	}
	return true
}

func (l *limiter) forgetOld(now time.Time) {
	for key, w := range l.windows {
		if now.Sub(w.start) >= limiterWindow {
			delete(l.windows, key)
		}
	}
}
