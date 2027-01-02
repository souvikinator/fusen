package overlay

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// forAll is the rule for everything a policy names no rule of its own for.
const forAll = "default-src"

// A need is one thing a page has to accept for fusen to work in it: the entry that says so, the rule to add where a
// policy has only forAll, and the rules that can refuse it. A browser asks only the first of those that a policy has.
type need struct {
	entry string
	own   string
	rules []string
}

// needsAt are the needs of a probe that is served at address. A photo is painted from a picture in a data: address,
// which asks nobody for anything.
func needsAt(address string) []need {
	return []need{
		{entry: address, own: "script-src", rules: []string{"script-src-elem", "script-src", forAll}},
		{entry: "data:", own: "img-src", rules: []string{"img-src", forAll}},
	}
}

// allowProbe has the page's own security policies accept what the probe at address needs. Everything else in the page
// stays byte for byte as its author wrote it. For its scripts that is an address, the one kind of entry that leaves a
// page's own inline scripts working: next to a nonce or a hash, browsers ignore 'unsafe-inline'.
func allowProbe(page []byte, address string) ([]byte, error) {
	var out bytes.Buffer
	tokens := html.NewTokenizer(bytes.NewReader(page))
	rest := page
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			if !errors.Is(tokens.Err(), io.EOF) {
				return nil, fmt.Errorf("read page: %w", tokens.Err())
			}
			out.Write(rest)
			return out.Bytes(), nil
		}
		written := rest[:len(tokens.Raw())]
		rest = rest[len(written):]
		if kind == html.StartTagToken || kind == html.SelfClosingTagToken {
			tag := tokens.Token()
			if allowIn(&tag, needsAt(address)) {
				out.WriteString(tag.String())
				continue
			}
		}
		out.Write(written)
	}
}

func allowIn(tag *html.Token, needs []need) bool {
	if tag.DataAtom != atom.Meta || !strings.EqualFold(valueOf(tag, "http-equiv"), "Content-Security-Policy") {
		return false
	}
	at := slices.IndexFunc(tag.Attr, func(attr html.Attribute) bool { return attr.Key == "content" })
	if at < 0 {
		return false
	}
	rules := rulesOf(tag.Attr[at].Val)
	isLimited := false
	for _, need := range needs {
		accepting, isRefused := accept(rules, need)
		rules, isLimited = accepting, isLimited || isRefused
	}
	tag.Attr[at].Val = joined(rules)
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

func rulesOf(policy string) [][]string {
	var rules [][]string
	for rule := range strings.SplitSeq(policy, ";") {
		words := strings.Fields(rule)
		if len(words) > 0 {
			rules = append(rules, words)
		}
	}
	return rules
}

// accept gives the rules with what is needed accepted, and whether they refused it until now.
func accept(rules [][]string, needed need) ([][]string, bool) {
	for _, name := range needed.rules {
		at := slices.IndexFunc(rules, func(rule []string) bool { return strings.EqualFold(rule[0], name) })
		if at < 0 {
			continue
		}
		if slices.ContainsFunc(rules[at], isEntry(needed.entry)) {
			return rules, false
		}
		accepting := append(slices.DeleteFunc(slices.Clone(rules[at]), isEntry("'none'")), needed.entry)
		if name == forAll {
			accepting[0] = needed.own
			return append(rules, accepting), true
		}
		rules[at] = accepting
		return rules, true
	}
	return rules, false
}

func isEntry(entry string) func(string) bool {
	return func(other string) bool { return strings.EqualFold(other, entry) }
}

func joined(rules [][]string) string {
	lines := make([]string, 0, len(rules))
	for _, rule := range rules {
		lines = append(lines, strings.Join(rule, " "))
	}
	return strings.Join(lines, "; ")
}
