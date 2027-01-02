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

// IsInvisible reports characters nobody sees: format characters, and all others that Unicode says to show as nothing.
func IsInvisible(r rune) bool {
	return unicode.In(r, unicode.Cf, unicode.Variation_Selector, unicode.Other_Default_Ignorable_Code_Point)
}

// isNeeded reports the invisible characters that change how the letters around them look: the two that join or part
// them, and the two that pick text or emoji. The signs that go in front of a number are format characters, but show.
func isNeeded(r rune) bool {
	return strings.ContainsRune("\u200C\u200D\uFE0E\uFE0F", r) || unicode.Is(unicode.Prepended_Concatenation_Mark, r)
}

// StripControls removes control characters, keeping tabs, and whatever could carry words that nobody sees.
func StripControls(text string) string {
	return strings.Map(func(r rune) rune {
		if r != '\t' && (unicode.IsControl(r) || (IsInvisible(r) && !isNeeded(r))) {
			return -1
		}
		return r
	}, text)
}
