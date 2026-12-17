package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/update"
)

func keygenPair(t *testing.T) (public, private string) {
	t.Helper()
	var out bytes.Buffer
	err := run([]string{"keygen"}, noEnv, &out)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(out.String(), "\n")
	public, isPublic := strings.CutPrefix(lines[0], "public=")
	private, isPrivate := strings.CutPrefix(lines[1], "private=")
	if len(lines) != 3 || lines[2] != "" || !isPublic || !isPrivate {
		t.Fatalf("keygen printed %q", out.String())
	}
	return public, private
}

func noEnv(string) string { return "" }

func envOf(values map[string]string) func(string) string {
	return func(name string) string { return values[name] }
}

func sumsFile(t *testing.T) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "checksums.txt")
	err := os.WriteFile(file, []byte("abc  fusen.tar.gz\n"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func TestSignWritesASignatureThePublicKeyAccepts(t *testing.T) {
	t.Parallel()
	public, private := keygenPair(t)
	tests := map[string]map[string]string{
		"with the public key":    {signingVariable: private, publicVariable: public},
		"without the public key": {signingVariable: private},
	}
	for name, env := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			file := sumsFile(t)
			var out bytes.Buffer
			err := run([]string{"sign", file}, envOf(env), &out)
			if err != nil {
				t.Fatal(err)
			}
			if out.Len() != 0 {
				t.Errorf("sign printed %q", out.String())
			}
			key, err := update.ParseKey(public)
			if err != nil {
				t.Fatal(err)
			}
			text, err := os.ReadFile(file + update.SignatureSuffix)
			if err != nil {
				t.Fatal(err)
			}
			signature, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(text)))
			if err != nil || !ed25519.Verify(key, []byte("abc  fusen.tar.gz\n"), signature) {
				t.Errorf("signature %q does not verify (%v)", text, err)
			}
		})
	}
}

func TestSignRefusesKeysItCannotUse(t *testing.T) {
	t.Parallel()
	public, private := keygenPair(t)
	otherPublic, _ := keygenPair(t)
	tests := map[string]struct {
		env  map[string]string
		want error
	}{
		"no private key":                  {map[string]string{publicVariable: public}, errNoSeed},
		"private key that is not base64":  {map[string]string{signingVariable: "!!"}, errBadSeed},
		"private key of the wrong length": {map[string]string{signingVariable: "AAAA"}, errBadSeed},
		"another pair's public key":       {map[string]string{signingVariable: private, publicVariable: otherPublic}, errKeyMismatch},
		"broken public key":               {map[string]string{signingVariable: private, publicVariable: "AAAA"}, update.ErrBadKey},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			file := sumsFile(t)
			err := run([]string{"sign", file}, envOf(test.env), &bytes.Buffer{})
			if !errors.Is(err, test.want) {
				t.Fatalf("err = %v, want %v", err, test.want)
			}
			if strings.Contains(err.Error(), private) {
				t.Errorf("the error shows the private key: %v", err)
			}
			_, statErr := os.Stat(file + update.SignatureSuffix)
			if !errors.Is(statErr, os.ErrNotExist) {
				t.Errorf("a signature was written anyway (%v)", statErr)
			}
		})
	}
}

func TestRunRefusesOtherArguments(t *testing.T) {
	t.Parallel()
	for _, args := range [][]string{nil, {"sign"}, {"keygen", "extra"}, {"verify", "x"}} {
		err := run(args, noEnv, &bytes.Buffer{})
		if !errors.Is(err, errUsage) {
			t.Errorf("run(%v) = %v, want usage", args, err)
		}
	}
}
