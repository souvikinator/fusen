package web

import (
	"strings"
	"testing"
)

func TestPaletteIsLightWithDarkOverrides(t *testing.T) {
	t.Parallel()
	css := Palette()
	light, dark, found := strings.Cut(css, "@media(prefers-color-scheme:dark){")
	if !found {
		t.Fatalf("the palette has no dark block:\n%s", css)
	}
	checks := []struct{ block, name, want string }{
		{light, "light", ":root{color-scheme:light dark;"},
		{light, "light", "--card:#ffffff;"},
		{light, "light", "--red-strong:#d2401f;"},
		{dark, "dark", ":root{"},
		{dark, "dark", "--card:#181a1f;"},
	}
	for _, check := range checks {
		if !strings.Contains(check.block, check.want) {
			t.Errorf("the %s block is missing %q:\n%s", check.name, check.want, css)
		}
	}
	if strings.Contains(dark, "--red-strong:") {
		t.Errorf("the dark block repeats a colour that doesn't change:\n%s", css)
	}
}
