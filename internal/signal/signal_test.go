package signal_test

import (
	"testing"

	"github.com/souvikinator/fusen/internal/signal"
)

func woken(wait <-chan struct{}) bool {
	select {
	case <-wait:
		return true
	default:
		return false
	}
}

func TestNotifyWakesEveryWaiter(t *testing.T) {
	t.Parallel()
	changed := signal.New()
	first, second := changed.Wait(), changed.Wait()
	if woken(first) {
		t.Fatal("woke before any Notify")
	}
	changed.Notify()
	if !woken(first) || !woken(second) {
		t.Error("a waiter slept through Notify")
	}
}

func TestAWaitAfterNotifyNeedsTheNextOne(t *testing.T) {
	t.Parallel()
	changed := signal.New()
	changed.Notify()
	next := changed.Wait()
	if woken(next) {
		t.Fatal("an old Notify woke a new waiter")
	}
	changed.Notify()
	if !woken(next) {
		t.Error("the next Notify didn't wake the waiter")
	}
}
