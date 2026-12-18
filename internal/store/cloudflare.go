package store

import (
	"cmp"
	"slices"
)

// Cloudflare is where a page is published on the owner's Cloudflare Worker.
type Cloudflare struct {
	PageID     string `json:"pageId"`
	Token      string `json:"token"`
	Link       string `json:"link"`
	Version    int    `json:"version"`
	ExpiresAt  *Time  `json:"expiresAt,omitempty"`
	UpdatedAt  Time   `json:"updatedAt"`
	Phone      string `json:"phone,omitempty"`
	RenderedBy string `json:"renderedBy,omitempty"`
}

// SetCloudflare remembers where the page is published on the Worker.
func (s *Store) SetCloudflare(record Cloudflare) error {
	return s.write(func(d *state) ([]string, error) {
		if d.Pages[record.PageID] == nil {
			return nil, ErrNoPage
		}
		record.UpdatedAt = d.now()
		d.Cloudflare[record.PageID] = &record
		return []string{record.PageID}, nil
	})
}

// CloudflareOf returns where the page is published on the Worker, if it is.
func (s *Store) CloudflareOf(pageID string) (Cloudflare, bool) {
	return lookup(s, cloudflareOf, pageID)
}

// CloudflarePages returns every page published on the Worker, by page id.
func (s *Store) CloudflarePages() []Cloudflare {
	s.mu.Lock()
	defer s.mu.Unlock()
	records := make([]Cloudflare, 0, len(s.data.Cloudflare))
	for _, record := range s.data.Cloudflare {
		records = append(records, *record)
	}
	slices.SortFunc(records, func(a, b Cloudflare) int { return cmp.Compare(a.PageID, b.PageID) })
	return records
}

// ForgetCloudflare drops the record of the page on the Worker.
func (s *Store) ForgetCloudflare(pageID string) error {
	return forget(s, cloudflareOf, pageID)
}
