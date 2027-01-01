package overlay

import (
	"bytes"
	"slices"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// scriptRules are the rules that say which scripts a page may load. A browser asks only the first one a policy has.
var scriptRules = []string{"script-src-elem", "script-src", "default-src"}

// allowScripts adds one address to the scripts that the page's own security policies accept. Everything else in the
// page stays byte for byte as its author wrote it. An address is the one kind of entry that leaves a page's own inline
// scripts working: next to a nonce or a hash, browsers ignore 'unsafe-inline'.
func allowScripts(page []byte, address string) []byte {
	var out bytes.Buffer
	tokens := html.NewTokenizer(bytes.NewReader(page))
	copied, at := 0, 0
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			out.Write(page[copied:])
			return out.Bytes()
		}
		start := at
		at += len(tokens.Raw())
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		tag := tokens.Token()
		if !allowIn(&tag, address) {
			continue
		}
		out.Write(page[copied:start])
		out.WriteString(tag.String())
		copied = at
	}
}

func allowIn(tag *html.Token, address string) bool {
	if tag.DataAtom != atom.Meta || !strings.EqualFold(valueOf(tag, "http-equiv"), "Content-Security-Policy") {
		return false
	}
	at := slices.IndexFunc(tag.Attr, func(attr html.Attribute) bool { return attr.Key == "content" })
	if at < 0 {
		return false
	}
	policy, isLimited := withAddress(tag.Attr[at].Val, address)
	tag.Attr[at].Val = policy
	return isLimited
}

func valueOf(tag *html.Token, name string) string {
	for _, attr := range tag.Attr {
		if attr.Key == name {
			return attr.Val
		}
	}
	return ""
}

// withAddress is a policy that also accepts scripts from address, and whether the policy limits scripts at all.
func withAddress(policy, address string) (string, bool) {
	var rules [][]string
	for rule := range strings.SplitSeq(policy, ";") {
		words := strings.Fields(rule)
		if len(words) > 0 {
			rules = append(rules, words)
		}
	}
	for _, name := range scriptRules {
		at := slices.IndexFunc(rules, func(rule []string) bool { return strings.EqualFold(rule[0], name) })
		if at < 0 {
			continue
		}
		accepted := slices.DeleteFunc(slices.Clone(rules[at][1:]), func(entry string) bool {
			return strings.EqualFold(entry, "'none'")
		})
		if name == "default-src" {
			rules = append(rules, []string{"script-src"})
			at = len(rules) - 1
		}
		rules[at] = append(append([]string{rules[at][0]}, accepted...), address)
		return joined(rules), true
	}
	return policy, false
}

func joined(rules [][]string) string {
	lines := make([]string, 0, len(rules))
	for _, rule := range rules {
		lines = append(lines, strings.Join(rule, " "))
	}
	return strings.Join(lines, "; ")
}
