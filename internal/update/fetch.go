package update

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/souvikinator/fusen/internal/safefile"
)

const (
	binaryName    = "fusen"
	checksumsName = "checksums.txt"

	maxDownload = 200 << 20

	octetStream = "application/octet-stream"
)

var (
	// ErrNoBuild means the release has no archive for this system, no checksums, or no signature.
	ErrNoBuild = errors.New("release has no such file")
	// ErrBadChecksum means the archive does not match checksums.txt.
	ErrBadChecksum = errors.New("checksum does not match")
	// ErrBadArchive means the archive holds anything other than one regular file named fusen.
	ErrBadArchive = errors.New("archive must hold only the file fusen")
	// ErrTooLarge means a download or an unpacked file is over the size cap.
	ErrTooLarge = errors.New("file is too large")
)

// ArchiveName is the file that holds the build of release version for a system.
func ArchiveName(version, goos, goarch string) string {
	return fmt.Sprintf("fusen_%s_%s_%s.tar.gz", strings.TrimPrefix(version, "v"), goos, goarch)
}

// Fetch downloads, verifies and unpacks the release's build as dir/fusen and returns that path.
func (s Source) Fetch(ctx context.Context, release Release, goos, goarch, dir string) (string, error) {
	key, err := s.releaseKey()
	if err != nil {
		return "", err
	}
	name := ArchiveName(release.Version, goos, goarch)
	archiveURL, err := release.asset(name)
	if err != nil {
		return "", err
	}
	sumsURL, err := release.asset(checksumsName)
	if err != nil {
		return "", err
	}
	signatureURL, err := release.asset(checksumsName + SignatureSuffix)
	if err != nil {
		return "", err
	}
	sums, err := s.signedText(ctx, key, sumsURL, signatureURL)
	if err != nil {
		return "", err
	}
	want, err := checksumOf(sums, name)
	if err != nil {
		return "", err
	}
	archive, err := s.download(ctx, archiveURL, dir, want, maxDownload)
	if err != nil {
		return "", err
	}
	defer func() { _ = os.Remove(archive) }()
	return unpack(archive, filepath.Join(dir, binaryName), maxDownload)
}

func (s Source) releaseKey() (ed25519.PublicKey, error) {
	if s.keyErr != nil {
		return nil, s.keyErr
	}
	if len(s.Key) != ed25519.PublicKeySize {
		return nil, ErrNoKey
	}
	return s.Key, nil
}

func (r Release) asset(name string) (string, error) {
	url, ok := r.Assets[name]
	if !ok {
		return "", fmt.Errorf("%s: %w", name, ErrNoBuild)
	}
	return url, nil
}

func (s Source) signedText(ctx context.Context, key ed25519.PublicKey, url, signatureURL string) ([]byte, error) {
	text, err := s.text(ctx, url)
	if err != nil {
		return nil, err
	}
	signature, err := s.text(ctx, signatureURL)
	if err != nil {
		return nil, err
	}
	err = verify(key, text, signature)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", url, err)
	}
	return text, nil
}

func (s Source) text(ctx context.Context, url string) ([]byte, error) {
	response, err := s.get(ctx, url, octetStream)
	if err != nil {
		return nil, err
	}
	defer func() { _ = response.Body.Close() }()
	text, err := io.ReadAll(io.LimitReader(response.Body, maxTextFile+1))
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", url, err)
	}
	if len(text) > maxTextFile {
		return nil, fmt.Errorf("read %s: %w", url, ErrTooLarge)
	}
	return text, nil
}

func checksumOf(sums []byte, name string) (string, error) {
	for line := range strings.SplitSeq(string(sums), "\n") {
		sum, file, found := strings.Cut(line, "  ")
		if found && file == name {
			return sum, nil
		}
	}
	return "", fmt.Errorf("%s has no line for %s: %w", checksumsName, name, ErrBadChecksum)
}

func (s Source) download(ctx context.Context, url, dir, want string, limit int64) (string, error) {
	response, err := s.get(ctx, url, octetStream)
	if err != nil {
		return "", err
	}
	defer func() { _ = response.Body.Close() }()
	file, err := os.CreateTemp(dir, ".download-*")
	if err != nil {
		return "", fmt.Errorf("download %s: %w", url, err)
	}
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(file, hash), io.LimitReader(response.Body, limit+1))
	err = errors.Join(copyErr, file.Close())
	if err == nil && size > limit {
		err = ErrTooLarge
	}
	if err == nil && hex.EncodeToString(hash.Sum(nil)) != want {
		err = ErrBadChecksum
	}
	if err != nil {
		_ = os.Remove(file.Name())
		return "", fmt.Errorf("download %s: %w", url, err)
	}
	return file.Name(), nil
}

func unpack(archive, target string, limit int64) (string, error) {
	file, err := os.Open(archive)
	if err != nil {
		return "", fmt.Errorf("unpack %s: %w", archive, err)
	}
	defer func() { _ = file.Close() }()
	unzipped, err := gzip.NewReader(file)
	if err != nil {
		return "", fmt.Errorf("unpack %s: %w", archive, errors.Join(err, ErrBadArchive))
	}
	files := tar.NewReader(unzipped)
	header, err := files.Next()
	if err != nil {
		return "", fmt.Errorf("unpack %s: %w", archive, errors.Join(err, ErrBadArchive))
	}
	if header.Typeflag != tar.TypeReg || header.Name != binaryName {
		return "", fmt.Errorf("unpack %s: entry %q: %w", archive, header.Name, ErrBadArchive)
	}
	err = writeBinary(target, files, limit)
	if err != nil {
		return "", fmt.Errorf("unpack %s: %w", archive, err)
	}
	_, err = files.Next()
	if !errors.Is(err, io.EOF) {
		_ = os.Remove(target)
		return "", fmt.Errorf("unpack %s: %w", archive, errors.Join(err, ErrBadArchive))
	}
	return target, nil
}

func writeBinary(target string, content io.Reader, limit int64) error {
	file, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("write %s: %w", target, err)
	}
	size, copyErr := io.Copy(file, io.LimitReader(content, limit+1))
	err = errors.Join(copyErr, file.Chmod(0o755), file.Close())
	if err == nil && size > limit {
		err = ErrTooLarge
	}
	if err != nil {
		_ = os.Remove(target)
		return fmt.Errorf("write %s: %w", target, err)
	}
	return nil
}
