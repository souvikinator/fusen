package web

import (
	"slices"
	"testing"
)

func TestBlocksAreTheSharedOnes(t *testing.T) {
	t.Parallel()
	blocks := Blocks()
	for _, name := range []string{"h1", "p", "td", "img", "svg"} {
		if !slices.Contains(blocks, name) {
			t.Errorf("%q is not in %v", name, blocks)
		}
	}
}
