package update_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/update"
)

func TestStatusIsReadBackAsWritten(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "update-status.json")
	want := update.Status{
		To: "v1.2.0", State: update.Failed, Step: "deploy the Worker", Error: "no network",
		At: time.Date(2026, 12, 11, 9, 30, 0, 0, time.UTC),
	}
	err := update.WriteStatus(file, want)
	if err != nil {
		t.Fatal(err)
	}
	got, ok, err := update.ReadStatus(file)
	if err != nil || !ok {
		t.Fatalf("ReadStatus = %v, %v", ok, err)
	}
	if got != want {
		t.Errorf("status = %+v, want %+v", got, want)
	}
}

func TestNoStatusFileMeansNoUpdateRanYet(t *testing.T) {
	t.Parallel()
	_, ok, err := update.ReadStatus(filepath.Join(t.TempDir(), "update-status.json"))
	if err != nil || ok {
		t.Errorf("ReadStatus = %v, %v; want no status and no error", ok, err)
	}
}

func TestAStatusFileThatIsNotJSONIsAnError(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "update-status.json")
	err := os.WriteFile(file, []byte("not json"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = update.ReadStatus(file)
	if err == nil {
		t.Error("ReadStatus of a broken file gave no error")
	}
}
