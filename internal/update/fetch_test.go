package update_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/souvikinator/fusen/internal/update"
)

const (
	testVersion = "v1.2.3"
	archiveFile = "fusen_1.2.3_linux_amd64.tar.gz"

	sumsFile      = "checksums.txt"
	signatureFile = "checksums.txt.sig"
)

type entry struct {
	name     string
	typeflag byte
	content  string
}

func regular(name, content string) entry { return entry{name, tar.TypeReg, content} }

func makeArchive(t *testing.T, entries ...entry) []byte {
	t.Helper()
	var buffer bytes.Buffer
	zipped := gzip.NewWriter(&buffer)
	archive := tar.NewWriter(zipped)
	for _, e := range entries {
		header := &tar.Header{Name: e.name, Typeflag: e.typeflag, Mode: 0o644, Size: int64(len(e.content))}
		if e.typeflag == tar.TypeSymlink {
			header.Linkname = "/bin/sh"
		}
		err := archive.WriteHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		_, err = archive.Write([]byte(e.content))
		if err != nil {
			t.Fatal(err)
		}
	}
	err := errors.Join(archive.Close(), zipped.Close())
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func checksumLine(data []byte, name string) string {
	sum := sha256.Sum256(data)
	return fmt.Sprintf("%s  %s\n", hex.EncodeToString(sum[:]), name)
}

func releaseServer(t *testing.T, files map[string][]byte) (update.Source, update.Release) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		accept := r.Header.Get("Accept")
		if accept != "application/octet-stream" {
			t.Errorf("Accept = %q, want application/octet-stream for a download", accept)
		}
		data, ok := files[r.URL.Path[1:]]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, err := w.Write(data)
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(server.Close)
	release := update.Release{Version: testVersion, Assets: map[string]string{}}
	for name := range files {
		release.Assets[name] = server.URL + "/" + name
	}
	return sourceFor(server), release
}

func newKey(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return public, private
}

func signedRelease(t *testing.T, files map[string][]byte) (update.Source, update.Release) {
	t.Helper()
	public, private := newKey(t)
	sums, ok := files[sumsFile]
	if ok {
		files[signatureFile] = []byte(update.Sign(private, sums) + "\n")
	}
	source, release := releaseServer(t, files)
	source.Key = public
	return source, release
}

func mustFail(t *testing.T, source update.Source, release update.Release, want error) {
	t.Helper()
	dir := t.TempDir()
	path, err := source.Fetch(t.Context(), release, "linux", "amd64", dir)
	if !errors.Is(err, want) {
		t.Fatalf("err = %v, want %v", err, want)
	}
	if path != "" {
		t.Errorf("path = %q on failure", path)
	}
	left, readErr := os.ReadDir(dir)
	if readErr != nil || len(left) != 0 {
		t.Errorf("failure left %v in the folder (%v)", left, readErr)
	}
}

func TestFetchDownloadsChecksUnpacksAndMakesItExecutable(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "the new binary"))
	source, release := signedRelease(t, map[string][]byte{
		archiveFile: archive,
		sumsFile:    []byte(checksumLine([]byte("other"), "fusen_1.2.3_darwin_arm64.tar.gz") + checksumLine(archive, archiveFile)),
	})
	dir := t.TempDir()

	path, err := source.Fetch(t.Context(), release, "linux", "amd64", dir)
	if err != nil {
		t.Fatal(err)
	}
	if path != filepath.Join(dir, "fusen") {
		t.Errorf("path = %q", path)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != "the new binary" {
		t.Errorf("binary holds %q (%v)", got, err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o755 {
		t.Errorf("mode = %v (%v), want 0755", info.Mode(), err)
	}
	left, err := os.ReadDir(dir)
	if err != nil || len(left) != 1 {
		t.Errorf("the folder holds %v, want only fusen (%v)", left, err)
	}
}

func TestFetchRefusesAReleaseWithoutTheFiles(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "x"))
	sums := []byte(checksumLine(archive, archiveFile))
	tests := map[string]map[string][]byte{
		"no archive for this system": {sumsFile: sums},
		"no checksums":               {archiveFile: archive},
		"no signature":               {archiveFile: archive, sumsFile: sums},
	}
	for name, files := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			source, release := releaseServer(t, files)
			source.Key, _ = newKey(t)
			mustFail(t, source, release, update.ErrNoBuild)
		})
	}
}

func TestFetchRefusesChecksumsItCannotTrust(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "x"))
	sums := []byte(checksumLine(archive, archiveFile))
	swapped := makeArchive(t, regular("fusen", "y"))
	public, private := newKey(t)
	_, stranger := newKey(t)
	good := []byte(update.Sign(private, sums))
	tests := map[string]map[string][]byte{
		"checksums changed after signing": {archiveFile: swapped, sumsFile: []byte(checksumLine(swapped, archiveFile)), signatureFile: good},
		"signed with another key":         {archiveFile: archive, sumsFile: sums, signatureFile: []byte(update.Sign(stranger, sums))},
		"signature cut short":             {archiveFile: archive, sumsFile: sums, signatureFile: good[:len(good)/2]},
		"signature that is not base64":    {archiveFile: archive, sumsFile: sums, signatureFile: []byte("!!")},
		"empty signature":                 {archiveFile: archive, sumsFile: sums, signatureFile: {}},
	}
	for name, files := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			source, release := releaseServer(t, files)
			source.Key = public
			mustFail(t, source, release, update.ErrBadSignature)
		})
	}
}

func TestFetchRefusesWithoutAUsableKey(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "x"))
	files := map[string][]byte{archiveFile: archive, sumsFile: []byte(checksumLine(archive, archiveFile))}
	signed, release := signedRelease(t, files)
	short := signed
	short.Key = signed.Key[:16]
	tests := map[string]struct {
		source update.Source
		want   error
	}{
		"no key":             {update.Source{URL: signed.URL, Client: signed.Client, Version: signed.Version}, update.ErrNoKey},
		"short key":          {short, update.ErrNoKey},
		"build without key":  {update.NewSource(signed.URL, signed.Version, ""), update.ErrNoKey},
		"build with bad key": {update.NewSource(signed.URL, signed.Version, "not a key"), update.ErrBadKey},
		"build with half":    {update.NewSource(signed.URL, signed.Version, "AAAA"), update.ErrBadKey},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			mustFail(t, test.source, release, test.want)
		})
	}
}

func TestNewSourceFetchesWithTheKeyOfTheBuild(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "the new binary"))
	signed, release := signedRelease(t, map[string][]byte{archiveFile: archive, sumsFile: []byte(checksumLine(archive, archiveFile))})
	source := update.NewSource(signed.URL, signed.Version, base64.StdEncoding.EncodeToString(signed.Key))
	source.Client = signed.Client

	_, err := source.Fetch(t.Context(), release, "linux", "amd64", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
}

func TestFetchRefusesAnArchiveThatDoesNotMatchItsChecksum(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "x"))
	tampered := makeArchive(t, regular("fusen", "y"))
	tests := map[string]string{
		"different file":  checksumLine(tampered, archiveFile),
		"no line for it":  checksumLine(archive, "fusen_1.2.3_darwin_arm64.tar.gz"),
		"empty":           "",
		"sum without gap": hex.EncodeToString(make([]byte, 32)) + " " + archiveFile + "\n",
	}
	for name, sums := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			source, release := signedRelease(t, map[string][]byte{archiveFile: archive, sumsFile: []byte(sums)})
			mustFail(t, source, release, update.ErrBadChecksum)
		})
	}
}

func TestFetchRefusesAnArchiveWithAnythingButOneFusenFile(t *testing.T) {
	t.Parallel()
	tests := map[string][]entry{
		"empty":               nil,
		"another name":        {regular("evil", "x")},
		"a path":              {regular("bin/fusen", "x")},
		"a parent path":       {regular("../fusen", "x")},
		"a directory":         {{"fusen", tar.TypeDir, ""}},
		"a symlink":           {{"fusen", tar.TypeSymlink, ""}},
		"fusen and a second":  {regular("fusen", "x"), regular("extra", "y")},
		"fusen listed twice":  {regular("fusen", "x"), regular("fusen", "y")},
		"extra before fusen":  {regular("extra", "y"), regular("fusen", "x")},
		"fusen and a symlink": {regular("fusen", "x"), {"link", tar.TypeSymlink, ""}},
	}
	for name, entries := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			archive := makeArchive(t, entries...)
			source, release := signedRelease(t, map[string][]byte{
				archiveFile: archive,
				sumsFile:    []byte(checksumLine(archive, archiveFile)),
			})
			mustFail(t, source, release, update.ErrBadArchive)
		})
	}
}

func TestFetchRefusesAFileThatIsNotAnArchive(t *testing.T) {
	t.Parallel()
	junk := []byte("not gzip at all")
	source, release := signedRelease(t, map[string][]byte{
		archiveFile: junk,
		sumsFile:    []byte(checksumLine(junk, archiveFile)),
	})
	mustFail(t, source, release, update.ErrBadArchive)
}

func TestFetchRefusesFailedDownloads(t *testing.T) {
	t.Parallel()
	archive := makeArchive(t, regular("fusen", "x"))
	source, release := signedRelease(t, map[string][]byte{
		archiveFile: archive,
		sumsFile:    []byte(checksumLine(archive, archiveFile)),
	})
	release.Assets[archiveFile] += "-gone"
	mustFail(t, source, release, update.ErrBadResponse)
}

func TestArchiveName(t *testing.T) {
	t.Parallel()
	got := update.ArchiveName("v1.2.3", "darwin", "arm64")
	if got != "fusen_1.2.3_darwin_arm64.tar.gz" {
		t.Errorf("ArchiveName = %q", got)
	}
}
