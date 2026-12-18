package snapshot

import (
	"fmt"
	"path"
	"regexp"
	"strings"
)

var (
	scriptImport = regexp.MustCompile(`(?:\bimport|\bexport)\s*(?:[\w$*{},\s]*\bfrom\s*)?\(?\s*['"]([^'"\n]+)['"]`)
	scriptFetch  = regexp.MustCompile("\\bfetch\\s*\\(\\s*['\"`]([^'\"`\\n]+)['\"`]")
)

// scanScript warns about files a script loads while it runs, which a frozen page can't serve. Imports resolve
// against the script's folder, dir; fetches against the page.
func (b *builder) scanScript(name, dir string, code []byte) {
	for _, match := range scriptImport.FindAllSubmatch(code, -1) {
		spec := string(match[1])
		if !strings.HasPrefix(spec, "./") && !strings.HasPrefix(spec, "../") {
			continue
		}
		b.skip(fmt.Sprintf("%s: imports %s, which isn't built in, so the script fails for viewers", name, path.Join(dir, spec)))
	}
	for _, match := range scriptFetch.FindAllSubmatch(code, -1) {
		rel, ok := localPath(string(match[1]))
		if !ok {
			continue
		}
		b.skip(fmt.Sprintf("%s: loads %s while it runs, which viewers can't get", name, rel))
	}
}
