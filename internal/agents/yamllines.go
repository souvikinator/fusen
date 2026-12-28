package agents

import (
	"bytes"
	"errors"
	"fmt"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"
)

var errYAMLLayout = errors.New("its layout is one fusen can't add lines to")

const yamlIndent = 2

// addYAML adds line under the keys in path, with the keys that are missing, and leaves every byte that was there alone:
// writing the file from its parsed form would lay out a person's comments and blank lines anew.
func addYAML(text []byte, path []string, line string) ([]byte, error) {
	var document yaml.Node
	err := yaml.Unmarshal(text, &document)
	if err != nil {
		return nil, fmt.Errorf("read YAML: %w", err)
	}
	if len(text) > 0 && !bytes.HasSuffix(text, []byte("\n")) {
		text = append(slices.Clone(text), '\n')
	}
	if len(document.Content) == 0 {
		return append(slices.Clone(text), nestedYAML(path, line, 0)...), nil
	}
	key, value, missing := findYAML(document.Content[0], path)
	if value.Style&yaml.FlowStyle != 0 {
		return addInlineYAML(text, value, inlineYAML(missing, line))
	}
	if key == nil {
		if value.Kind != yaml.MappingNode {
			return nil, errYAMLLayout
		}
		return append(slices.Clone(text), nestedYAML(missing, line, 0)...), nil
	}
	indent, err := yamlIndentUnder(key, value)
	if err != nil {
		return nil, err
	}
	at := lineEnd(text, key.Line)
	return slices.Insert(slices.Clone(text), at, nestedYAML(missing, line, indent)...), nil
}

// findYAML follows path from root as far as it exists: the last key found (nil if none), its value, and the keys that
// are missing under it.
func findYAML(root *yaml.Node, path []string) (key, value *yaml.Node, missing []string) {
	value = root
	for i, name := range path {
		if value.Kind != yaml.MappingNode {
			return key, value, path[i:]
		}
		found := false
		for j := 0; j < len(value.Content); j += 2 {
			if value.Content[j].Value == name {
				key, value, found = value.Content[j], value.Content[j+1], true
				break
			}
		}
		if !found {
			return key, value, path[i:]
		}
	}
	return key, value, nil
}

// yamlIndentUnder returns how far the lines under key are indented.
func yamlIndentUnder(key, value *yaml.Node) (int, error) {
	switch {
	case value.Kind == yaml.ScalarNode && value.Tag == "!!null" && value.Value == "":
		return key.Column - 1 + yamlIndent, nil
	case value.Kind != yaml.MappingNode && value.Kind != yaml.SequenceNode:
		return 0, errYAMLLayout
	default:
		return value.Column - 1, nil
	}
}

func nestedYAML(keys []string, line string, indent int) []byte {
	var out bytes.Buffer
	for _, key := range keys {
		out.WriteString(strings.Repeat(" ", indent) + key + ":\n")
		indent += yamlIndent
	}
	out.WriteString(strings.Repeat(" ", indent) + line + "\n")
	return out.Bytes()
}

// inlineYAML writes what nestedYAML does on one line, as a: {b: 1} or a: [b].
func inlineYAML(keys []string, line string) string {
	item, inList := strings.CutPrefix(line, "- ")
	for _, key := range slices.Backward(keys) {
		if inList {
			item = key + ": [" + item + "]"
		} else {
			item = key + ": {" + item + "}"
		}
		inList = false
	}
	return item
}

// addInlineYAML puts item first in a list or a map written as [a, b] or {a: 1}.
func addInlineYAML(text []byte, value *yaml.Node, item string) ([]byte, error) {
	at := lineEnd(text, value.Line-1) + value.Column
	if at > len(text) || text[at-1] != '[' && text[at-1] != '{' {
		return nil, errYAMLLayout
	}
	if len(value.Content) > 0 {
		item += ", "
	}
	return slices.Insert(slices.Clone(text), at, []byte(item)...), nil
}

// lineEnd returns where the line after line starts, counting lines from 1.
func lineEnd(text []byte, line int) int {
	at := 0
	for range line {
		at += bytes.IndexByte(text[at:], '\n') + 1
	}
	return at
}
