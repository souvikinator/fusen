package overlay

import (
	"bytes"
	"strings"
	"testing"
)

const (
	probeOrigin  = "http://fusen.localhost:4749"
	probeScripts = probeOrigin + "/_fusen/"
)

func withProbeAt(t *testing.T, page string) []byte {
	t.Helper()
	got, err := InjectProbe([]byte(page), Probe{PageID: "p", Origin: probeOrigin})
	if err != nil {
		t.Fatal(err)
	}
	return got
}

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

func TestAPagesPolicyLetsTheProbeRunAndPaint(t *testing.T) {
	t.Parallel()
	tests := map[string]struct{ policy, want string }{
		"its own scripts by hash": {
			"default-src 'none'; script-src 'sha256-a=' 'sha256-b='; img-src data:",
			"default-src 'none'; script-src 'sha256-a=' 'sha256-b=' " + probeScripts + "; img-src data:",
		},
		"inline scripts stay allowed": {
			"script-src 'unsafe-inline'", "script-src 'unsafe-inline' " + probeScripts,
		},
		"no scripts at all":              {"script-src 'none'", "script-src " + probeScripts},
		"an empty list":                  {"script-src", "script-src " + probeScripts},
		"only a default":                 {"default-src 'self'; img-src *", "default-src 'self'; img-src * data:; script-src 'self' " + probeScripts},
		"only a default of nothing":      {"default-src 'none'", "default-src 'none'; script-src " + probeScripts + "; img-src data:"},
		"a rule for script elements":     {"script-src 'self'; script-src-elem 'sha256-a='", "script-src 'self'; script-src-elem 'sha256-a=' " + probeScripts},
		"capitals and line breaks":       {"Default-Src 'none';\n Script-Src\n 'sha256-a='", "Default-Src 'none'; Script-Src 'sha256-a=' " + probeScripts + "; img-src data:"},
		"the first of two counts":        {"script-src 'self'; script-src *", "script-src 'self' " + probeScripts + "; script-src *"},
		"nothing about scripts":          {"img-src 'self'", "img-src 'self' data:"},
		"no pictures at all":             {"img-src 'none'", "img-src data:"},
		"pictures as they have to be":    {"img-src 'self' DATA:", "img-src 'self' DATA:"},
		"nothing that stands in the way": {"style-src 'self'", "style-src 'self'"},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			got := policiesOf(t, withProbeAt(t, withPolicy(test.policy)))
			if len(got) != 1 || got[0] != test.want {
				t.Errorf("policy %q became %q, want %q", test.policy, got, test.want)
			}
		})
	}
}

func TestEveryPolicyOfAPageLetsTheProbeInAndTheRestStaysAsWritten(t *testing.T) {
	t.Parallel()
	start := "<!DOCTYPE html>\r\n<HTML lang=en><HEAD>\n<title>a &amp; b &nbsp; é</title>"
	between := "\r\n<script>if (a < b) document.title = '<meta>'</script><P CLASS=a  id='b' >x</p\n>"
	end := "<br/><!-- never closed"
	page := start + `<META HTTP-EQUIV='content-security-policy' CONTENT="script-src 'self'">` + between +
		`<meta http-equiv="Content-Security-Policy" content="default-src 'none'"/>` + end
	want := start + `<meta http-equiv="content-security-policy" content="script-src &#39;self&#39; ` + probeScripts + `">` +
		between + `<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src ` +
		probeScripts + `; img-src data:"/>` + end
	got := withProbeAt(t, page)
	if !bytes.HasPrefix(got, []byte(want)) {
		t.Errorf("the page became\n%s\nwant it to start with\n%s", got, want)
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
			got := withProbeAt(t, page)
			if !bytes.HasPrefix(got, []byte(page)) {
				t.Errorf("the page changed:\n%s\nbecame\n%s", page, got)
			}
		})
	}
}
