package overlay

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
)

const ticking = "<script>setInterval(tick, 300)</script>"

func treeOf(t *testing.T, page string) string {
	t.Helper()
	tree, err := Written([]byte(page))
	if err != nil {
		t.Fatal(err)
	}
	if tree != "" && !json.Valid([]byte(tree)) {
		t.Fatalf("not JSON: %s", tree)
	}
	return tree
}

var fingerprints = regexp.MustCompile(`,[1-9]\d*`)

func TestWrittenFollowsThePagesElements(t *testing.T) {
	t.Parallel()
	for _, test := range []struct{ name, page, want string }{
		{"a heading and a paragraph", "<h1>One</h1><p>Two</p>", "[0,0,[0,x],[1,x],[2,0]]"},
		{"tags left open", "<ul><li>One<li>Two</ul><p>Three<p>Four", "[0,0,[0,0,[0,x],[1,x]],[1,x],[2,x,[0,0]]]"},
		{"a table without its body", "<table><tr><td>1<td>2</table>", "[0,0,[0,0,[0,0,[0,0,[0,x],[1,x]]]],[1,0]]"},
		{"text and comments take no place", "Hi <!-- one --><br><p>One</p>", "[0,0,[0,0],[1,x],[2,0]]"},
		{"a part in a part", "<blockquote><p>One</p></blockquote>", "[0,0,[0,x,[0,x]],[1,0]]"},
		{"elements changes aren't marked on", "<div><span>One</span></div><p>Two</p>", "[0,0,[0,0,[0,0]],[1,x],[2,0]]"},
		{"the probe stands before what follows the body", "<body><p>One</p></body><p>Two</p>", "[0,0,[0,x],[1,0],[2,x]]"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			got := treeOf(t, "<!doctype html><head>"+ticking+"</head>"+test.page)
			// A place is a small number after a bracket; a fingerprint is what follows it.
			shape := fingerprints.ReplaceAllString(got, ",x")
			if shape != test.want {
				t.Errorf("got %s, want %s", shape, test.want)
			}
		})
	}
}

func TestWrittenTellsWhatTheFileSaysApart(t *testing.T) {
	t.Parallel()
	const page = `<p id="count">Counting</p>`
	for _, test := range []struct {
		name, edited string
		isSame       bool
	}{
		{"nothing", page, true},
		{"only its spaces", "<p id=\"count\">\n  Counting\n</p>", true},
		{"only its class", `<p id="count" class="big">Counting</p>`, true},
		{"its words", `<p id="count">Counting up</p>`, false},
		{"words inside it", `<p id="count">Counting <b>up</b></p>`, false},
		{"its id", `<p id="total">Counting</p>`, false},
		{"its element", `<h2 id="count">Counting</h2>`, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			isSame := treeOf(t, page+ticking) == treeOf(t, test.edited+ticking)
			if isSame != test.isSame {
				t.Errorf("same: %v, want %v", isSame, test.isSame)
			}
		})
	}
	if treeOf(t, `<img src="a.png">`+ticking) == treeOf(t, `<img src="b.png">`+ticking) {
		t.Error("another image reads like the one before")
	}
}

func TestWrittenSaysNothingOfAPageWithoutScripts(t *testing.T) {
	t.Parallel()
	for _, page := range []string{"", "<h1>One</h1><p>Two</p>", "<body><p>One</p></body>"} {
		got := treeOf(t, page)
		if got != "" {
			t.Errorf("%q: %s", page, got)
		}
	}
}

func TestWrittenFailsOnAPageNestedTooDeep(t *testing.T) {
	t.Parallel()
	_, err := Written([]byte(ticking + strings.Repeat("<div>", 2_000) + "<p>One</p>"))
	if err == nil {
		t.Error("no error for a page the parser gives up on")
	}
}
