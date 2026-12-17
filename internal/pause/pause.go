// Package pause sleeps until a duration passes or the context ends.
package pause

import (
	"context"
	"time"
)

// For sleeps for d and reports false if ctx ended first.
func For(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
