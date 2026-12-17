package update

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

const smallCap = 1024

func TestDownloadRefusesMoreThanTheCap(t *testing.T) {
	t.Parallel()
	body := bytes.Repeat([]byte("x"), smallCap+1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, err := w.Write(body)
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(server.Close)
	sum := sha256.Sum256(body)
	dir := t.TempDir()
	source := Source{URL: server.URL, Client: server.Client(), Version: "v1.0.0"}

	_, err := source.download(t.Context(), server.URL, dir, hex.EncodeToString(sum[:]), smallCap)
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("err = %v, want ErrTooLarge", err)
	}
	left, err := os.ReadDir(dir)
	if err != nil || len(left) != 0 {
		t.Errorf("failure left %v in the folder (%v)", left, err)
	}
}

func TestUnpackRefusesAFileThatGrowsPastTheCap(t *testing.T) {
	t.Parallel()
	var buffer bytes.Buffer
	zipped := gzip.NewWriter(&buffer)
	files := tar.NewWriter(zipped)
	header := &tar.Header{Name: "fusen", Typeflag: tar.TypeReg, Mode: 0o644, Size: smallCap + 1}
	err := files.WriteHeader(header)
	if err != nil {
		t.Fatal(err)
	}
	_, err = files.Write(make([]byte, smallCap+1))
	if err != nil {
		t.Fatal(err)
	}
	err = errors.Join(files.Close(), zipped.Close())
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	archive := filepath.Join(dir, "archive.tar.gz")
	err = os.WriteFile(archive, buffer.Bytes(), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "fusen")

	_, err = unpack(archive, target, smallCap)
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("err = %v, want ErrTooLarge", err)
	}
	_, err = os.Stat(target)
	if !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the oversized file was left behind (%v)", err)
	}
}
