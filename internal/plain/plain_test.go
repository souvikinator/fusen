package plain_test

import (
	"testing"

	"github.com/souvikinator/fusen/internal/plain"
)

func TestIsSpace(t *testing.T) {
	t.Parallel()
	for _, r := range []rune{' ', '\t', '\n', '\u0085', '\u00A0', '\u2028', '\uFEFF'} {
		if !plain.IsSpace(r) {
			t.Errorf("%U should count as space", r)
		}
	}
	for _, r := range []rune{'a', '0', '\u200B', '…'} {
		if plain.IsSpace(r) {
			t.Errorf("%U should not count as space", r)
		}
	}
}

func TestSquash(t *testing.T) {
	t.Parallel()
	got := plain.Squash("  one\n\ttwo   three \n")
	if got != "one two three" {
		t.Errorf("got %q", got)
	}
}

func TestClip(t *testing.T) {
	t.Parallel()
	cases := []struct {
		text  string
		limit int
		want  string
	}{
		{"short", 5, "short"},
		{"longer", 5, "long…"},
		{"日本語のテキスト", 4, "日本語…"},
		{"ab", 1, "…"},
		{"", 3, ""},
	}
	for _, c := range cases {
		got := plain.Clip(c.text, c.limit)
		if got != c.want {
			t.Errorf("Clip(%q, %d) = %q, want %q", c.text, c.limit, got, c.want)
		}
	}
}

func TestStripControls(t *testing.T) {
	t.Parallel()
	got := plain.StripControls("a\x1b[31mb\tc\u202Ed\x00\ne")
	if got != "a[31mb\tcde" {
		t.Errorf("got %q", got)
	}
}
