package update

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/souvikinator/fusen/internal/safefile"
)

// State is where an update stands.
type State string

// The states of an update.
const (
	Running State = "running"
	Failed  State = "failed"
	Done    State = "done"
)

// Status is how the last `fusen update` went.
type Status struct {
	To    string    `json:"to"`
	State State     `json:"state"`
	Step  string    `json:"step,omitempty"`
	Error string    `json:"error,omitempty"`
	At    time.Time `json:"at"`
}

// WriteStatus saves status in file.
func WriteStatus(file string, status Status) error {
	data, err := json.Marshal(status)
	if err != nil {
		return fmt.Errorf("save %s: %w", file, err)
	}
	return safefile.Write(file, data, safefile.PrivateFile)
}

// ReadStatus loads the status in file; ok is false when no update ran yet.
func ReadStatus(file string) (status Status, ok bool, err error) {
	data, exists, err := safefile.Read(file)
	if err != nil || !exists {
		return Status{}, false, err
	}
	err = json.Unmarshal(data, &status)
	if err != nil {
		return Status{}, false, fmt.Errorf("read %s: %w", file, err)
	}
	return status, true, nil
}
