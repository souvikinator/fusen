// Package token makes the random secrets fusen hands out.
package token

import (
	"crypto/rand"
	"encoding/base64"
)

const size = 32

// New returns 32 random bytes as unpadded URL-safe base64.
func New() string {
	secret := make([]byte, size)
	_, _ = rand.Read(secret) // Since Go 1.24 rand.Read never returns an error.
	return base64.RawURLEncoding.EncodeToString(secret)
}
