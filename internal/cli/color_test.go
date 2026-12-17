package cli

import (
	"regexp"
	"strings"
	"testing"
)

func TestPainterChoosesColourFromTheTerminal(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		isTerminal bool
		vars       map[string]string
		want       painter
	}{
		"a pipe":                {false, nil, painter{}},
		"NO_COLOR":              {true, map[string]string{"NO_COLOR": "1"}, painter{}},
		"a dumb terminal":       {true, map[string]string{"TERM": "dumb"}, painter{}},
		"a 16-colour terminal":  {true, map[string]string{"TERM": "xterm"}, painter{ansiVermilion, ansiGreen}},
		"truecolor":             {true, map[string]string{"COLORTERM": "truecolor"}, painter{truecolorVermilion, truecolorGreen}},
		"24bit":                 {true, map[string]string{"COLORTERM": "24bit"}, painter{truecolorVermilion, truecolorGreen}},
		"NO_COLOR beats colour": {true, map[string]string{"NO_COLOR": "1", "COLORTERM": "truecolor"}, painter{}},
	} {
		got := newPainter(test.isTerminal, func(name string) string { return test.vars[name] })
		if got != test.want {
			t.Errorf("%s: got %+v, want %+v", name, got, test.want)
		}
	}
}

var escapes = regexp.MustCompile("\x1b\\[[0-9;]*m")

func TestDoctorWearsColourOnlyOnATerminal(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	plain := w.run("", "doctor")
	if escapes.MatchString(plain.out) {
		t.Fatalf("a pipe got colour:\n%q", plain.out)
	}
	if !strings.Contains(plain.out, "ok  fusen test at /usr/local/bin/fusen\n") {
		t.Fatalf("the plain report changed:\n%s", plain.out)
	}

	w.onTerminal = true
	ansi := w.run("", "doctor")
	stripped := escapes.ReplaceAllString(ansi.out, "")
	if stripped != plain.out {
		t.Errorf("colour changed more than the escapes:\n%s\nvs\n%s", stripped, plain.out)
	}
	for _, want := range []string{"\x1b[32mok\x1b[0m", "\x1b[1;31mfusen\x1b[0m", "\x1b[1;31m!!\x1b[0m"} {
		if !strings.Contains(ansi.out, want) {
			t.Errorf("16-colour report lacks %q:\n%q", want, ansi.out)
		}
	}
	if strings.Count(ansi.out, "\x1b[1;31mfusen\x1b[0m") != 1 {
		t.Errorf("the name should be painted once:\n%q", ansi.out)
	}

	w.vars["COLORTERM"] = "truecolor"
	truecolor := w.run("", "doctor")
	if !strings.Contains(truecolor.out, "\x1b[38;2;31;157;92mok\x1b[0m") || !strings.Contains(truecolor.out, "\x1b[1;38;2;240;80;45mfusen\x1b[0m") {
		t.Errorf("24-bit report:\n%q", truecolor.out)
	}

	w.vars["NO_COLOR"] = "1"
	off := w.run("", "doctor")
	if off.out != plain.out {
		t.Errorf("NO_COLOR still got colour:\n%q", off.out)
	}
}
