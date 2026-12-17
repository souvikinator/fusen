package update

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

const (
	// DefaultURL is where releases are looked up unless FUSEN_UPDATE_URL says otherwise.
	DefaultURL = "https://api.github.com/repos/souvikinator/fusen"

	maxTextFile = 1 << 20
)

var (
	// ErrBadResponse means the release server answered with something other than success.
	ErrBadResponse = errors.New("unexpected response")
	// ErrBadRelease means the latest release is not tagged vMAJOR.MINOR.PATCH.
	ErrBadRelease = errors.New("latest release has no usable version")
)

// Source is a release server, the version of the fusen that asks, and the key releases are signed with.
type Source struct {
	URL     string
	Client  *http.Client
	Version string
	Key     ed25519.PublicKey

	keyErr error
}

// Release is a published version and where its files can be downloaded.
type Release struct {
	Version string
	Assets  map[string]string
}

// NewSource looks releases up at url, or at DefaultURL when url is empty, and trusts those signed with key.
func NewSource(url, version, key string) Source {
	if url == "" {
		url = DefaultURL
	}
	parsed, err := ParseKey(key)
	return Source{URL: url, Client: http.DefaultClient, Version: version, Key: parsed, keyErr: err}
}

// Latest asks the server for the newest release.
func (s Source) Latest(ctx context.Context) (Release, error) {
	url := strings.TrimSuffix(s.URL, "/") + "/releases/latest"
	response, err := s.get(ctx, url, "application/vnd.github+json")
	if err != nil {
		return Release{}, err
	}
	defer func() { _ = response.Body.Close() }()
	var body struct {
		TagName string `json:"tag_name"`
		Assets  []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	err = json.NewDecoder(io.LimitReader(response.Body, maxTextFile)).Decode(&body)
	if err != nil {
		return Release{}, fmt.Errorf("read the latest release from %s: %w", url, err)
	}
	if !IsRelease(body.TagName) {
		return Release{}, fmt.Errorf("%s: tag %q: %w", url, body.TagName, ErrBadRelease)
	}
	release := Release{Version: body.TagName, Assets: make(map[string]string, len(body.Assets))}
	for _, asset := range body.Assets {
		release.Assets[asset.Name] = asset.URL
	}
	return release, nil
}

func (s Source) get(ctx context.Context, url, accept string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, http.NoBody)
	if err != nil {
		return nil, fmt.Errorf("get %s: %w", url, err)
	}
	request.Header.Set("User-Agent", "fusen/"+s.Version)
	request.Header.Set("Accept", accept)
	response, err := s.Client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("get %s: %w", url, err)
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		_ = response.Body.Close()
		return nil, fmt.Errorf("get %s: %s: %w", url, response.Status, ErrBadResponse)
	}
	return response, nil
}
