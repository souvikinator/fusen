package cli

type painter struct {
	vermilion, green string
}

const (
	truecolorVermilion = "1;38;2;240;80;45"
	truecolorGreen     = "38;2;31;157;92"
	ansiVermilion      = "1;31"
	ansiGreen          = "32"
)

func newPainter(isTerminal bool, getenv func(string) string) painter {
	if !isTerminal || getenv("NO_COLOR") != "" || getenv("TERM") == "dumb" {
		return painter{}
	}
	switch getenv("COLORTERM") {
	case "truecolor", "24bit":
		return painter{vermilion: truecolorVermilion, green: truecolorGreen}
	default:
		return painter{vermilion: ansiVermilion, green: ansiGreen}
	}
}

func paint(sgr, text string) string {
	if sgr == "" {
		return text
	}
	return "\x1b[" + sgr + "m" + text + "\x1b[0m"
}

func (p painter) fine(text string) string { return paint(p.green, text) }

func (p painter) look(text string) string { return paint(p.vermilion, text) }
