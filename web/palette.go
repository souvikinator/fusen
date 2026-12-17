package web

import (
	"slices"
	"strings"
	"sync"
)

type colors struct {
	Light map[string]string `json:"light"`
	Dark  map[string]string `json:"dark"`
}

// Palette is the light and dark colours as CSS custom properties on :root.
var Palette = sync.OnceValue(func() string {
	var palette colors
	readData("overlay/colors.js", &palette)
	return ":root{color-scheme:light dark;" + declarations(palette.Light) + "}" +
		"@media(prefers-color-scheme:dark){:root{" + declarations(palette.Dark) + "}}"
})

func declarations(values map[string]string) string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	slices.Sort(names)
	var out strings.Builder
	for _, name := range names {
		out.WriteString("--" + name + ":" + values[name] + ";")
	}
	return out.String()
}
