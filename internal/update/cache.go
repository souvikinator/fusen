package update

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/souvikinator/fusen/internal/safefile"
)

// CheckEvery is how long an answer from the release server stays good.
const CheckEvery = 8 * time.Hour

// Cache remembers the latest release in a file.
type Cache struct {
	File string
}

type cached struct {
	CheckedAt time.Time `json:"checkedAt"`
	Latest    string    `json:"latest"`
}

// Latest returns the cached release version, asking the source once the cache is CheckEvery old.
func (c Cache) Latest(ctx context.Context, source Source, now time.Time) (string, error) {
	saved, err := c.read()
	if err != nil {
		return "", err
	}
	age := now.Sub(saved.CheckedAt)
	if IsRelease(saved.Latest) && age >= 0 && age < CheckEvery {
		return saved.Latest, nil
	}
	release, err := source.Latest(ctx)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(cached{CheckedAt: now, Latest: release.Version})
	if err != nil {
		return "", fmt.Errorf("save %s: %w", c.File, err)
	}
	err = safefile.Write(c.File, data, safefile.PrivateFile)
	if err != nil {
		return "", err
	}
	return release.Version, nil
}

// Known returns the cached release version however old it is, or "" when there is none. It never asks the source.
func (c Cache) Known() (string, error) {
	saved, err := c.read()
	return saved.Latest, err
}

func (c Cache) read() (cached, error) {
	var saved cached
	data, exists, err := safefile.Read(c.File)
	if err != nil || !exists {
		return saved, err
	}
	err = json.Unmarshal(data, &saved)
	if err != nil {
		// The cache is only a shortcut: a damaged one costs a fresh check, which rewrites it.
		saved = cached{}
	}
	return saved, nil
}
