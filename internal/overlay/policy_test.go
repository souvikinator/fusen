package overlay

import (
	"bytes"
	"strings"
	"testing"
)

const probeScripts = "http://fusen.localhost:4749/_fusen/"

func withPolicy(policy string) string {
	return `<!doctype html><html><head><meta charset="utf-8">` +
		`<meta http-equiv="Content-Security-Policy" content="` + policy + `"></head><body><p>x</p></body></html>`
}

func policiesOf(t *testing.T, page []byte) []string {
	t.Helper()
	var policies []string
	for _, found := range tagsOf(t, page) {
		if found.name == "meta" && strings.EqualFold(found.attrs["http-equiv"], "Content-Security-Policy") {
			policies = append(policies, found.attrs["content"])
		}
	}
	return policies
}

func TestAPagesPolicyLetsTheProbeIn(t *testing.T) {
	t.Parallel()
	tests := map[string]struct{ policy, want string }{
		"its own scripts by hash": {
			"default-src 'none'; script-src 'sha256-a=' 'sha256-b='; img-src data:",
			"default-src 'none'; script-src 'sha256-a=' 'sha256-b=' " + probeScripts + "; img-src data:",
		},
		"inline scripts stay allowed": {
			"script-src 'unsafe-inline'", "script-src 'unsafe-inline' " + probeScripts,
		},
		"no scripts at all":          {"script-src 'none'", "script-src " + probeScripts},
		"an empty list":              {"script-src", "script-src " + probeScripts},
		"only a default":             {"default-src 'self'; img-src *", "default-src 'self'; img-src *; script-src 'self' " + probeScripts},
		"only a default of nothing":  {"default-src 'none'", "default-src 'none'; script-src " + probeScripts},
		"a rule for script elements": {"script-src 'self'; script-src-elem 'sha256-a='", "script-src 'self'; script-src-elem 'sha256-a=' " + probeScripts},
		"capitals and line breaks":   {"Default-Src 'none';\n Script-Src\n 'sha256-a='", "Default-Src 'none'; Script-Src 'sha256-a=' " + probeScripts},
		"the first of two counts":    {"script-src 'self'; script-src *", "script-src 'self' " + probeScripts + "; script-src *"},
		"nothing about scripts":      {"img-src data:", "img-src data:"},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			page := InjectProbe([]byte(withPolicy(test.policy)), Probe{PageID: "p", Scripts: probeScripts})
			got := policiesOf(t, page)
			if len(got) != 1 || got[0] != test.want {
				t.Errorf("policy %q became %q, want %q", test.policy, got, test.want)
			}
		})
	}
}

func TestEveryPolicyOfAPageLetsTheProbeIn(t *testing.T) {
	t.Parallel()
	page := `<META HTTP-EQUIV='content-security-policy' CONTENT="script-src 'self'">` +
		`<meta http-equiv="Content-Security-Policy" content="default-src 'none'"><p>x</p>`
	got := policiesOf(t, InjectProbe([]byte(page), Probe{PageID: "p", Scripts: probeScripts}))
	if len(got) != 2 || !strings.Contains(got[0], probeScripts) || !strings.Contains(got[1], probeScripts) {
		t.Errorf("policies: %q", got)
	}
}

func TestOnlyTheRealPolicyOfAPageIsTouched(t *testing.T) {
	t.Parallel()
	lookalike := `<meta http-equiv="Content-Security-Policy" content="script-src 'self'">`
	pages := map[string]string{
		"in a comment":      "<!-- " + lookalike + " --><p>x</p>",
		"in a script":       "<script>const tag = '" + lookalike + "'</script><p>x</p>",
		"in a text area":    "<textarea>" + lookalike + "</textarea>",
		"another meta":      `<meta name="description" content="script-src 'self'"><p>x</p>`,
		"report only":       `<meta http-equiv="Content-Security-Policy-Report-Only" content="script-src 'self'"><p>x</p>`,
		"no policy":         "<!DOCTYPE html>\r\n<P CLASS=a  id='b' >x &amp; y &nbsp; é</p\n><br/>",
		"cut off in a tag":  "<p>x</p><div class=",
		"cut off in a list": "<p>x</p><!-- never closed",
		"a policy of none":  `<meta http-equiv="Content-Security-Policy"><p>x</p>`,
	}
	for name, page := range pages {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			got := InjectProbe([]byte(page), Probe{PageID: "p", Scripts: probeScripts})
			if !bytes.HasPrefix(got, []byte(page)) {
				t.Errorf("the page changed:\n%s\nbecame\n%s", page, got)
			}
		})
	}
}
