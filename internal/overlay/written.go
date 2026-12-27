package overlay

import (
	"bytes"
	"fmt"
	"hash/crc32"
	"slices"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"github.com/souvikinator/fusen/web"
)

// Written says what each part of a page reads in its file, before any script runs, so the probe can tell an edit from
// what the page changes by itself. It is a JSON tree along the page's elements, from the body down: each is
// [place among its siblings, fingerprint of what the file says there, ...the elements in it]. The fingerprint is 0 for
// an element changes aren't marked on, and one that has no part in it at all is left out. The tree is empty for a page
// without scripts of its own, which changes nothing by itself.
func Written(page []byte) (string, error) {
	// The probe's own script is in the tree the browser builds, so it is in this one.
	root, err := html.Parse(bytes.NewReader(insertLast(page, []byte("<script></script>"))))
	if err != nil {
		return "", fmt.Errorf("read the parts of the page: %w", err)
	}
	var body *html.Node
	scripts := 0
	for node := range root.Descendants() {
		if node.DataAtom == atom.Body {
			body = node
		}
		if node.DataAtom == atom.Script {
			scripts++
		}
	}
	hasOwnScript := scripts > 1
	if body == nil || !hasOwnScript {
		return "", nil
	}
	return strings.TrimPrefix(partsAt(body, 0), ","), nil
}

func partsAt(element *html.Node, place int) string {
	var inner strings.Builder
	next := 0
	for child := range element.ChildNodes() {
		if child.Type == html.ElementNode {
			inner.WriteString(partsAt(child, next))
			next++
		}
	}
	isBlock := slices.Contains(web.Blocks(), element.Data)
	if !isBlock && inner.Len() == 0 {
		return ""
	}
	var said uint32
	if isBlock {
		said = fingerprint(element)
	}
	return fmt.Sprintf(",[%d,%d%s]", place, said, inner.String())
}

func fingerprint(element *html.Node) uint32 {
	text := textIn(element)
	if element.DataAtom == atom.Img {
		text = attribute(element, "src")
	}
	words := strings.Join(strings.Fields(text), " ")
	return crc32.ChecksumIEEE([]byte(element.Data + "#" + attribute(element, "id") + ":" + words))
}

func attribute(element *html.Node, name string) string {
	for _, attr := range element.Attr {
		if attr.Key == name {
			return attr.Val
		}
	}
	return ""
}

func textIn(element *html.Node) string {
	var text strings.Builder
	for node := range element.Descendants() {
		if node.Type == html.TextNode {
			text.WriteString(node.Data)
		}
	}
	return text.String()
}
