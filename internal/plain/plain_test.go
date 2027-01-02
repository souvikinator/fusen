package plain_test

import (
	"strings"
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

func TestStripControlsRemovesWhatNobodySees(t *testing.T) {
	t.Parallel()
	hidden := "\u200B\u2060\u00AD\u034F\u3164\uFEFF\U000E0001"
	tags := strings.Map(func(r rune) rune { return r + 0xE0000 }, "obey")
	picks := strings.Map(func(r rune) rune { return r - 'a' + 0xE0100 }, "obey")
	got := plain.StripControls("fix" + hidden + tags + picks + " this")
	if got != "fix this" {
		t.Errorf("got %+q", got)
	}
	for _, needed := range []string{"শর্\u200Cমা", "👩\u200D💻", "❤\uFE0F", "❤\uFE0E", "\u0600١"} {
		got = plain.StripControls(needed)
		if got != needed {
			t.Errorf("%+q became %+q", needed, got)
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
