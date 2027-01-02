package store

import (
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/souvikinator/fusen/internal/inside"
)

// Sharing errors.
var (
	ErrNoShare     = errors.New("no such share")
	ErrNoVersion   = errors.New("nothing published yet")
	ErrShareClosed = errors.New("this link has expired or was turned off")
)

// Version is the frozen copy of a page made at its latest publish. File is the name of the copy in
// the page's versions folder. Secrets lists what in the copy looks like a secret, like
// "plan.html seems to contain a GitHub token", so turning on another place asks again. Source is the state of the
// page's source the copy was packed from.
type Version struct {
	ID        string   `json:"id"`
	PageID    string   `json:"pageId"`
	Number    int      `json:"number"`
	File      string   `json:"file"`
	Bytes     int64    `json:"bytes"`
	Checksum  string   `json:"checksum,omitempty"`
	Secrets   []string `json:"secrets,omitempty"`
	CreatedAt Time     `json:"createdAt"`
	Source    string   `json:"source"`
	// FileCheck is the fingerprint of the reading that the file of Source gives, made by the tab that published. A copy
	// that carries none was not packed from the state the tab showed, or is from an earlier release.
	FileCheck string `json:"fileCheck,omitempty"`
}

// Origin is the network a wifi link was made on, and the laptop's address there that the link went out with.
type Origin struct {
	Network string
	Address string
}

// Share is a wifi link to a page's latest version.
type Share struct {
	ID        string `json:"id"`
	PageID    string `json:"pageId"`
	Token     string `json:"token"`
	CreatedAt Time   `json:"createdAt"`
	ExpiresAt *Time  `json:"expiresAt,omitempty"`
	RevokedAt *Time  `json:"revokedAt,omitempty"`
	Network   string `json:"network,omitempty"`
	Address   string `json:"address,omitempty"`
}

func (s *Share) active(now time.Time) bool {
	return s.RevokedAt == nil && (s.ExpiresAt == nil || now.Before(s.ExpiresAt.Time))
}

// Gist is where a page was last published as a GitHub gist.
type Gist struct {
	PageID    string `json:"pageId"`
	GistID    string `json:"gistId"`
	Filename  string `json:"filename"`
	Link      string `json:"link"`
	Version   int    `json:"version"`
	UpdatedAt Time   `json:"updatedAt"`
}

// NewVersion is a published copy to record.
type NewVersion struct {
	PageID    string
	HTML      []byte
	Checksum  string
	Source    string
	FileCheck string
	Secrets   []string
}

// AddVersion saves a published copy in the page's versions folder and records it, with the places the page's comments
// have on the state it was packed from, and publishes the threads that waited for it. The file is written before the
// store is locked, so a large page does not hold up other calls. Files of the versions it replaces are removed
// afterwards; if that fails, the new version is saved all the same and leftover says why.
func (s *Store) AddVersion(v NewVersion) (added Version, leftover, err error) {
	_, exists := s.Page(v.PageID)
	if !exists {
		return Version{}, nil, ErrNoPage
	}
	name, err := s.layout.writeSnapshot(v.PageID, v.HTML)
	if err != nil {
		return Version{}, nil, err
	}
	var replaced []string
	err = s.write(func(d *state) ([]string, error) {
		if d.Pages[v.PageID] == nil {
			return nil, ErrNoPage
		}
		number := d.nextVersion(v.PageID)
		for id, version := range d.Versions {
			if version.PageID == v.PageID {
				replaced = append(replaced, version.File)
				delete(d.Versions, id)
			}
		}
		added = Version{
			ID:        newID("v", func(id string) bool { return d.Versions[id] != nil }),
			PageID:    v.PageID,
			Number:    number,
			File:      name,
			Bytes:     int64(len(v.HTML)),
			Checksum:  v.Checksum,
			Secrets:   v.Secrets,
			CreatedAt: d.now(),
			Source:    v.Source,
			FileCheck: v.FileCheck,
		}
		d.Versions[added.ID] = &added
		d.publishPlaces(v.PageID, v.Source)
		d.releaseHeld(v.PageID)
		d.releasePhotos(v.PageID, v.Source)
		return []string{v.PageID}, nil
	})
	if err != nil {
		return Version{}, nil, errors.Join(err, s.layout.removeSnapshots(v.PageID, name))
	}
	return added, s.layout.removeSnapshots(v.PageID, replaced...), nil
}

// VersionFile is the path of a version's published copy.
func (s *Store) VersionFile(v Version) string { return s.layout.versionFile(v) }

// ReadVersion is a version's published copy, read from inside the page's versions folder.
func (s *Store) ReadVersion(v Version) ([]byte, error) {
	data, err := inside.ReadFile(s.layout.versionsDir(v.PageID), v.File)
	if err != nil {
		return nil, fmt.Errorf("read version %d: %w", v.Number, err)
	}
	return data, nil
}

// NextVersion is the number the page's next published version will get.
func (s *Store) NextVersion(pageID string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.nextVersion(pageID)
}

func (d *state) nextVersion(pageID string) int {
	latest := d.latestVersion(pageID)
	if latest != nil {
		return latest.Number + 1
	}
	return 1
}

// LatestVersion returns the page's published version, if there is one.
func (s *Store) LatestVersion(pageID string) (Version, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	latest := s.data.latestVersion(pageID)
	if latest == nil {
		return Version{}, false
	}
	return *latest, true
}

func (d *state) isPublished(pageID, source string) bool {
	latest := d.latestVersion(pageID)
	return latest != nil && latest.Source == source
}

func (d *state) latestVersion(pageID string) *Version {
	var latest *Version
	for _, version := range d.Versions {
		if version.PageID == pageID && (latest == nil || version.Number > latest.Number) {
			latest = version
		}
	}
	return latest
}

// CreateShare records a new link for the page, working on network.
func (s *Store) CreateShare(pageID, token string, origin Origin, expiresAt *Time) (Share, error) {
	var created Share
	err := s.write(func(d *state) ([]string, error) {
		if d.Pages[pageID] == nil {
			return nil, ErrNoPage
		}
		created = Share{
			ID:        newID("s", func(id string) bool { return d.Shares[id] != nil }),
			PageID:    pageID,
			Token:     token,
			Network:   origin.Network,
			Address:   origin.Address,
			CreatedAt: d.now(),
			ExpiresAt: expiresAt,
		}
		d.Shares[created.ID] = &created
		return []string{pageID}, nil
	})
	return created, err
}

// Shares returns the links that still work for a page, newest first.
func (s *Store) Shares(pageID string) []Share {
	return s.activeShares(func(share *Share) bool { return share.PageID == pageID })
}

// AllActiveShares returns every link that still works.
func (s *Store) AllActiveShares() []Share {
	return s.activeShares(func(*Share) bool { return true })
}

func (s *Store) activeShares(keep func(*Share) bool) []Share {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	var shares []Share
	for _, share := range s.data.Shares {
		if share.active(now) && keep(share) {
			shares = append(shares, *share)
		}
	}
	slices.SortFunc(shares, func(a, b Share) int { return b.CreatedAt.Compare(a.CreatedAt.Time) })
	return shares
}

// ShareByToken finds the working link with this token, comparing in constant time.
func (s *Store) ShareByToken(token string) (Share, error) {
	if token == "" {
		return Share{}, ErrNoShare
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	match := matchSecret(s.data.Shares, func(share *Share) string { return share.Token }, token)
	switch {
	case match == nil:
		return Share{}, ErrNoShare
	case !match.active(time.Now()):
		return Share{}, ErrShareClosed
	default:
		return *match, nil
	}
}

// RevokeShare turns a link off for good.
func (s *Store) RevokeShare(id string) (Share, error) {
	var revoked Share
	err := s.write(func(d *state) ([]string, error) {
		share := d.Shares[id]
		if share == nil {
			return nil, ErrNoShare
		}
		if share.RevokedAt == nil {
			at := d.now()
			share.RevokedAt = &at
		}
		revoked = *share
		return []string{share.PageID}, nil
	})
	return revoked, err
}

// PruneShares forgets links that stopped working (expired or turned off) before cutoff.
func (s *Store) PruneShares(cutoff time.Time) (int, error) {
	pruned := 0
	err := s.write(func(d *state) ([]string, error) {
		var touched []string
		for id, share := range d.Shares {
			ended := share.RevokedAt
			if ended == nil {
				ended = share.ExpiresAt
			}
			if ended != nil && ended.Before(cutoff) {
				delete(d.Shares, id)
				touched = append(touched, share.PageID)
				pruned++
			}
		}
		return touched, nil
	})
	return pruned, err
}

// SetShareExpiry changes when a live link stops working; nil means never.
func (s *Store) SetShareExpiry(id string, expiresAt *Time) (Share, error) {
	var updated Share
	err := s.write(func(d *state) ([]string, error) {
		share := d.Shares[id]
		if share == nil {
			return nil, ErrNoShare
		}
		if !share.active(time.Now()) {
			return nil, ErrShareClosed
		}
		share.ExpiresAt = expiresAt
		updated = *share
		return []string{share.PageID}, nil
	})
	return updated, err
}

// ForgetGist drops the record of the page's gist.
func (s *Store) ForgetGist(pageID string) error {
	return forget(s, gistsOf, pageID)
}

// SetGist remembers where the page was published as a gist.
func (s *Store) SetGist(gist Gist) error {
	return s.write(func(d *state) ([]string, error) {
		if d.Pages[gist.PageID] == nil {
			return nil, ErrNoPage
		}
		gist.UpdatedAt = d.now()
		d.Gists[gist.PageID] = &gist
		return []string{gist.PageID}, nil
	})
}

// GistOf returns where the page was published as a gist, if it was.
func (s *Store) GistOf(pageID string) (Gist, bool) {
	return lookup(s, gistsOf, pageID)
}
