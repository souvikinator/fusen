package update

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
)

// SignatureSuffix is added to a file's name to name the file that holds its signature.
const SignatureSuffix = ".sig"

var (
	// ErrNoKey means this build carries no release key, so it can't tell a real release from a fake.
	ErrNoKey = errors.New("this build has no release key, so it can't check updates")
	// ErrBadKey means the release key is not the base64 of an ed25519 public key.
	ErrBadKey = errors.New("the release key in this build is broken")
	// ErrBadSignature means checksums.txt was not signed with the release key.
	ErrBadSignature = errors.New("checksums.txt is not signed with the release key")
)

// ParseKey reads a release public key, written as the base64 of its 32 bytes.
func ParseKey(text string) (ed25519.PublicKey, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, ErrNoKey
	}
	key, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBadKey, err)
	}
	if len(key) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%w: it holds %d bytes, not %d", ErrBadKey, len(key), ed25519.PublicKeySize)
	}
	return key, nil
}

// Sign returns the signature of data as Fetch reads it, in base64.
func Sign(key ed25519.PrivateKey, data []byte) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(key, data))
}

func verify(key ed25519.PublicKey, data, signature []byte) error {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(signature)))
	if err != nil {
		return fmt.Errorf("%w: %w", ErrBadSignature, err)
	}
	if !ed25519.Verify(key, data, raw) {
		return ErrBadSignature
	}
	return nil
}
