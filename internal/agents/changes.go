package agents

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/souvikinator/fusen/internal/safefile"
)

// ChangeSet collects the file changes an install makes, with dry runs, backups and a log.
type ChangeSet struct {
	DryRun  bool
	Log     []string
	Changed int
	Found   bool
}

const (
	configDirMode  = 0o750
	configFileMode = 0o644
)

// Write puts content in a file that is all fusen's.
func (c *ChangeSet) Write(file string, content []byte) error {
	old, exists, err := safefile.Read(file)
	if err != nil {
		return err
	}
	c.Found = c.Found || exists
	return c.replace(file, old, exists, content)
}

// Skill puts fusen's skill in file. Finding one there doesn't mean fusen is installed in the agent: skills.sh and the
// plugin lists bring the skill alone.
func (c *ChangeSet) Skill(file string, skill []byte) error {
	old, exists, err := safefile.Read(file)
	if err != nil {
		return err
	}
	return c.replace(file, old, exists, skill)
}

func (c *ChangeSet) replace(file string, old []byte, exists bool, content []byte) error {
	if exists && bytes.Equal(old, content) {
		c.record("unchanged", file)
		return nil
	}
	if !c.DryRun {
		err := replaceFile(file, old, exists, content)
		if err != nil {
			return err
		}
	}
	c.Changed++
	if exists {
		c.record("updated", file)
	} else {
		c.record("created", file)
	}
	return nil
}

func replaceFile(file string, old []byte, exists bool, content []byte) error {
	err := os.MkdirAll(filepath.Dir(file), configDirMode)
	if err != nil {
		return fmt.Errorf("create %s: %w", filepath.Dir(file), err)
	}
	mode := fs.FileMode(configFileMode)
	if exists {
		target, err := filepath.EvalSymlinks(file)
		if err != nil {
			return fmt.Errorf("resolve %s: %w", file, err)
		}
		info, err := os.Stat(target)
		if err != nil {
			return fmt.Errorf("read %s: %w", file, err)
		}
		mode = info.Mode().Perm()
		err = safefile.Write(target+".bak", old, mode)
		if err != nil {
			return fmt.Errorf("back up %s: %w", file, err)
		}
		file = target
	}
	return safefile.Write(file, content, mode)
}

func (c *ChangeSet) record(what, file string) {
	c.Log = append(c.Log, fmt.Sprintf("%-11s%s", what, file))
}

// Hooks replaces fusen's hooks on the given events in a shared settings file. Its agent and other tools write that file
// too, each in its own layout, so one that already says the same is left as it is.
func (c *ChangeSet) Hooks(file string, rows []hookRow) error {
	old, exists, err := safefile.Read(file)
	if err != nil {
		return err
	}
	settings, err := parseObject(old)
	if err != nil {
		return fmt.Errorf("%s is not a JSON object, so fusen won't touch it: %w", file, err)
	}
	before, err := marshal(settings)
	if err != nil {
		return fmt.Errorf("read %s: %w", file, err)
	}
	found, err := setFusenHooks(settings, rows)
	if err != nil {
		return fmt.Errorf("update %s: %w", file, err)
	}
	c.Found = c.Found || found
	raw, err := marshal(settings)
	if err != nil {
		return fmt.Errorf("write %s: %w", file, err)
	}
	same, err := saysTheSame(before, raw)
	if err != nil {
		return fmt.Errorf("compare %s: %w", file, err)
	}
	if same {
		c.record("unchanged", file)
		return nil
	}
	var content bytes.Buffer
	err = json.Indent(&content, raw, "", "  ")
	if err != nil {
		return fmt.Errorf("write %s: %w", file, err)
	}
	content.WriteByte('\n')
	return c.replace(file, old, exists, content.Bytes())
}

var instructionsBlock = regexp.MustCompile(`(?s)<!-- fusen:begin -->.*?<!-- fusen:end -->\n?`)

// Instructions adds or refreshes fusen's instructions in a markdown file such as AGENTS.md.
func (c *ChangeSet) Instructions(file string, skill []byte) error {
	old, exists, err := safefile.Read(file)
	if err != nil {
		return err
	}
	block := []byte("<!-- fusen:begin -->\n" + strings.TrimSpace(stripFrontMatter(string(skill))) + "\n<!-- fusen:end -->\n")
	var content []byte
	switch {
	case instructionsBlock.Match(old):
		c.Found = true
		content = instructionsBlock.ReplaceAllLiteral(old, block)
	case len(bytes.TrimSpace(old)) == 0:
		content = block
	default:
		content = append(append(bytes.TrimRight(old, " \t\r\n"), "\n\n"...), block...)
	}
	return c.replace(file, old, exists, content)
}

func stripFrontMatter(text string) string {
	if !strings.HasPrefix(text, "---\n") {
		return text
	}
	end := strings.Index(text[4:], "\n---\n")
	if end >= 0 {
		return text[4+end+5:]
	}
	return text
}
