// Command release-sign makes the release key pair and signs a release's checksums with it.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/souvikinator/fusen/internal/update"
)

const (
	signingVariable = "FUSEN_RELEASE_SIGNING_KEY"
	publicVariable  = "FUSEN_RELEASE_PUBLIC_KEY"
)

var (
	errUsage       = errors.New("usage: release-sign keygen | release-sign sign <file>")
	errNoSeed      = errors.New("set " + signingVariable + " to the private key that keygen printed")
	errBadSeed     = errors.New(signingVariable + " is not the base64 of a 32-byte private key")
	errKeyMismatch = errors.New(signingVariable + " is not the private key of " + publicVariable)
)

func main() {
	err := run(os.Args[1:], os.Getenv, os.Stdout)
	if err != nil {
		fmt.Fprintln(os.Stderr, "release-sign:", err)
		os.Exit(1)
	}
}

func run(args []string, getenv func(string) string, out io.Writer) error {
	switch {
	case len(args) == 1 && args[0] == "keygen":
		return keygen(out)
	case len(args) == 2 && args[0] == "sign":
		return sign(args[1], getenv)
	default:
		return errUsage
	}
}

func keygen(out io.Writer) error {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return fmt.Errorf("make a key pair: %w", err)
	}
	encode := base64.StdEncoding.EncodeToString
	_, err = fmt.Fprintf(out, "public=%s\nprivate=%s\n", encode(public), encode(private.Seed()))
	if err != nil {
		return fmt.Errorf("print the key pair: %w", err)
	}
	return nil
}

func sign(file string, getenv func(string) string) error {
	key, err := signingKey(getenv)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return fmt.Errorf("sign %s: %w", file, err)
	}
	err = os.WriteFile(file+update.SignatureSuffix, []byte(update.Sign(key, data)+"\n"), 0o600)
	if err != nil {
		return fmt.Errorf("sign %s: %w", file, err)
	}
	return nil
}

func signingKey(getenv func(string) string) (ed25519.PrivateKey, error) {
	text := strings.TrimSpace(getenv(signingVariable))
	if text == "" {
		return nil, errNoSeed
	}
	seed, err := base64.StdEncoding.DecodeString(text)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errBadSeed
	}
	key := ed25519.NewKeyFromSeed(seed)
	if getenv(publicVariable) == "" {
		return key, nil
	}
	public, err := update.ParseKey(getenv(publicVariable))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", publicVariable, err)
	}
	if !public.Equal(key.Public()) {
		return nil, errKeyMismatch
	}
	return key, nil
}
