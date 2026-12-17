// Package plain turns text into plain text that is safe and short enough to print on a line.
package plain

import (
	"strings"
	"unicode"
)

// IsSpace reports Unicode white space or U+FEFF; must match the Worker's rules.js.
func IsSpace(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' }

// Squash joins the words of text with single spaces.
func Squash(text string) string { return strings.Join(strings.Fields(text), " ") }

// Clip cuts text to at most limit runes, ending with an ellipsis when cut; limit must be at least 1.
func Clip(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit-1]) + "…"
}

// StripControls removes control and bidi characters, keeping tabs.
func StripControls(text string) string {
	return strings.Map(func(r rune) rune {
		if r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r)) {
			return -1
		}
		return r
	}, text)
}
