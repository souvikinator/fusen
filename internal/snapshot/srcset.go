package snapshot

import (
	"slices"
	"strings"
)

const htmlSpace = " \t\n\f\r"

// A candidate is one of the files a srcset offers, and the screen it is for, like "2x" or "640w".
type candidate struct{ url, screen string }

func (c candidate) isOnThisSite() bool { return sitePath(c.url) != "" }

// parseSrcset splits a srcset the way browsers do: an address runs to the next space, so a data: URL keeps its commas.
func parseSrcset(srcset string) []candidate {
	var found []candidate
	rest := strings.TrimLeft(srcset, htmlSpace+",")
	for rest != "" {
		end := strings.IndexAny(rest, htmlSpace)
		if end < 0 {
			end = len(rest)
		}
		address, after := rest[:end], rest[end:]
		screen := ""
		if strings.HasSuffix(address, ",") {
			address = strings.TrimRight(address, ",")
		} else {
			screen, after, _ = strings.Cut(after, ",")
		}
		found = append(found, candidate{url: address, screen: strings.Trim(screen, htmlSpace)})
		rest = strings.TrimLeft(after, htmlSpace+",")
	}
	return found
}

// packedSrcset is srcset with its local files packed in. One that can't be packed is taken off the list, so browsers
// choose among the rest, or show the src image when none is left.
func (b *builder) packedSrcset(srcset string) (string, error) {
	offered := parseSrcset(srcset)
	if !slices.ContainsFunc(offered, candidate.isOnThisSite) {
		return srcset, nil
	}
	var kept []string
	for _, each := range offered {
		address := each.url
		if each.isOnThisSite() {
			packed, err := b.dataURL(address, "")
			if err != nil {
				return "", err
			}
			if packed == "" {
				continue
			}
			address = packed
		}
		kept = append(kept, strings.TrimSpace(address+" "+each.screen))
	}
	return strings.Join(kept, ", "), nil
}
