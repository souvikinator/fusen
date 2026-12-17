package token_test

import (
	"encoding/base64"
	"testing"

	"github.com/souvikinator/fusen/internal/token"
)

func TestNewIs32RandomBytesSafeInAURL(t *testing.T) {
	t.Parallel()
	raw, err := base64.RawURLEncoding.DecodeString(token.New())
	if err != nil || len(raw) != 32 {
		t.Fatalf("decoded to %d bytes, want 32 (%v)", len(raw), err)
	}
}

func TestNewNeverRepeats(t *testing.T) {
	t.Parallel()
	seen := map[string]bool{}
	for range 1000 {
		secret := token.New()
		if seen[secret] {
			t.Fatalf("%q came out twice", secret)
		}
		seen[secret] = true
	}
}
