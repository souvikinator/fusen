// Package web embeds the browser side of fusen: overlay, logo, gist viewer and Worker.
package web

import "embed"

// Overlay is the overlay's ES modules and the vendored Preact and snapDOM.
//
//go:embed overlay/*.js vendor/*.js
var Overlay embed.FS

// Logo is fusen's logo, served as every page's favicon.
//
//go:embed logo.svg
var Logo []byte

// Viewer is the gist viewer, for `fusen viewer export`.
//
//go:embed viewer
var Viewer embed.FS

// Worker is the Cloudflare Worker, for `fusen connect cloudflare`.
//
//go:embed worker/*.js
var Worker embed.FS
