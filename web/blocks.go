package web

import "sync"

// Blocks are the names of the elements changes are marked on, read once from the embedded blocks.js.
var Blocks = sync.OnceValue(func() []string {
	var blocks []string
	readData("overlay/blocks.js", &blocks)
	return blocks
})
