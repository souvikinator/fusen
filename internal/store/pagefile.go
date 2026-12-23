package store

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
)

var errUnreadable = errors.New("page file is unreadable")

// pageFile is the content of one page.json: a page and everything that belongs to it.
type pageFile struct {
	Format     int         `json:"format"`
	Page       Page        `json:"page"`
	Versions   []Version   `json:"versions,omitempty"`
	Shares     []Share     `json:"shares,omitempty"`
	Gist       *Gist       `json:"gist,omitempty"`
	Cloudflare *Cloudflare `json:"cloudflare,omitempty"`
	Comments   []Comment   `json:"comments,omitempty"`
}

// pageFile gathers what the state holds for one page, in an order that does not change between saves.
func (d *state) pageFile(pageID string) pageFile {
	file := pageFile{Format: d.Format, Page: *d.Pages[pageID], Gist: d.Gists[pageID], Cloudflare: d.Cloudflare[pageID]}
	for _, comment := range d.Comments {
		if comment.PageID == pageID {
			file.Comments = append(file.Comments, *comment)
		}
	}
	for _, share := range d.Shares {
		if share.PageID == pageID {
			file.Shares = append(file.Shares, *share)
		}
	}
	for _, version := range d.Versions {
		if version.PageID == pageID {
			file.Versions = append(file.Versions, *version)
		}
	}
	sortByCreated(file.Comments)
	slices.SortFunc(file.Shares, func(a, b Share) int { return cmp.Compare(a.ID, b.ID) })
	slices.SortFunc(file.Versions, func(a, b Version) int { return cmp.Compare(a.Number, b.Number) })
	return file
}

// addPage puts a page and its records in the state.
func (d *state) addPage(file *pageFile) {
	d.Pages[file.Page.ID] = &file.Page
	for i := range file.Comments {
		d.Comments[file.Comments[i].ID] = &file.Comments[i]
	}
	for i := range file.Shares {
		d.Shares[file.Shares[i].ID] = &file.Shares[i]
	}
	for i := range file.Versions {
		d.Versions[file.Versions[i].ID] = &file.Versions[i]
	}
	if file.Gist != nil {
		d.Gists[file.Page.ID] = file.Gist
	}
	if file.Cloudflare != nil {
		d.Cloudflare[file.Page.ID] = file.Cloudflare
	}
}

// dropPage removes a page and its records from the state.
func (d *state) dropPage(pageID string) {
	delete(d.Pages, pageID)
	d.dropRecords(func(id string) bool { return id == pageID })
}

// dropOrphans removes the records of pages the state does not have and says how many there were.
func (d *state) dropOrphans() int {
	return d.dropRecords(func(id string) bool { return d.Pages[id] == nil })
}

func (d *state) dropRecords(gone func(pageID string) bool) int {
	return dropWhere(d.Comments, func(c *Comment) string { return c.PageID }, gone) +
		dropWhere(d.Shares, func(s *Share) string { return s.PageID }, gone) +
		dropWhere(d.Versions, func(v *Version) string { return v.PageID }, gone) +
		dropWhere(d.Gists, func(g *Gist) string { return g.PageID }, gone) +
		dropWhere(d.Cloudflare, func(c *Cloudflare) string { return c.PageID }, gone)
}

func dropWhere[T any](table map[string]*T, pageOf func(*T) string, gone func(pageID string) bool) int {
	before := len(table)
	maps.DeleteFunc(table, func(_ string, record *T) bool { return gone(pageOf(record)) })
	return before - len(table)
}

func encodePage(file *pageFile) ([]byte, error) {
	raw, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode page %s: %w", file.Page.ID, err)
	}
	return raw, nil
}

// decodePage reads a page.json that belongs in the folder of pageID. A format newer than this fusen's
// is ErrNewerFormat, and anything else wrong with the file is errUnreadable.
func decodePage(raw []byte, pageID string) (pageFile, error) {
	var header struct {
		Format int `json:"format"`
	}
	err := json.Unmarshal(raw, &header)
	if err != nil {
		return pageFile{}, fmt.Errorf("%w: %w", errUnreadable, err)
	}
	if header.Format > len(steps)+1 {
		return pageFile{}, fmt.Errorf("page %s has format %d, this fusen knows up to %d: %w", pageID, header.Format, len(steps)+1, ErrNewerFormat)
	}
	var file pageFile
	err = json.Unmarshal(raw, &file)
	if err != nil {
		return pageFile{}, fmt.Errorf("%w: %w", errUnreadable, err)
	}
	if file.Page.ID != pageID {
		return pageFile{}, fmt.Errorf("%w: it holds page %q, not %q", errUnreadable, file.Page.ID, pageID)
	}
	return file, nil
}
