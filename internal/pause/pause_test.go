package pause_test

import (
	"context"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/pause"
)

func TestForWaitsOutTheDuration(t *testing.T) {
	t.Parallel()
	start := time.Now()
	if !pause.For(t.Context(), 20*time.Millisecond) {
		t.Fatal("reported the context ended, but it is still live")
	}
	if time.Since(start) < 20*time.Millisecond {
		t.Errorf("returned after %v, before the duration passed", time.Since(start))
	}
}

func TestForStopsWhenTheContextEnds(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	start := time.Now()
	if pause.For(ctx, time.Minute) {
		t.Fatal("reported a full sleep on an ended context")
	}
	if time.Since(start) > time.Second {
		t.Errorf("took %v to notice the context ended", time.Since(start))
	}
}
