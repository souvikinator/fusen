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
	// Places are the comments' places on the page as its file is now, and CopyPlaces those on its published copy.
	Places     map[string]Place `json:"places,omitempty"`
	CopyPlaces map[string]Place `json:"copyPlaces,omitempty"`
}

// pageFile gathers what the state holds for one page, in an order that does not change between saves.
func (d *state) pageFile(pageID string) pageFile {
	file := pageFile{
		Format: d.Format, Page: *d.Pages[pageID], Gist: d.Gists[pageID], Cloudflare: d.Cloudflare[pageID],
		Places: d.Places[pageID], CopyPlaces: d.CopyPlaces[pageID],
	}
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
	if len(file.Places) > 0 {
		d.Places[file.Page.ID] = file.Places
	}
	if len(file.CopyPlaces) > 0 {
		d.CopyPlaces[file.Page.ID] = file.CopyPlaces
	}
}

// dropPage removes a page and its records from the state.
func (d *state) dropPage(pageID string) {
	delete(d.Pages, pageID)
	delete(d.Gists, pageID)
	delete(d.Cloudflare, pageID)
	delete(d.Places, pageID)
	delete(d.CopyPlaces, pageID)
	maps.DeleteFunc(d.Comments, func(_ string, comment *Comment) bool { return comment.PageID == pageID })
	maps.DeleteFunc(d.Shares, func(_ string, share *Share) bool { return share.PageID == pageID })
	maps.DeleteFunc(d.Versions, func(_ string, version *Version) bool { return version.PageID == pageID })
}

func encodePage(file *pageFile) ([]byte, error) {
	raw, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode page %s: %w", file.Page.ID, err)
	}
	return raw, nil
}

// decodePage reads a page.json that belongs in the folder of pageID. A format newer than current, this fusen's, is
// ErrNewerFormat, and anything else wrong with the file is errUnreadable.
func decodePage(raw []byte, pageID string, current int) (pageFile, error) {
	var header struct {
		Format int `json:"format"`
	}
	err := json.Unmarshal(raw, &header)
	if err != nil {
		return pageFile{}, fmt.Errorf("%w: %w", errUnreadable, err)
	}
	switch {
	case header.Format > current:
		return pageFile{}, fmt.Errorf("page %s has format %d, this fusen knows up to %d: %w", pageID, header.Format, current, ErrNewerFormat)
	case header.Format < firstFormat:
		return pageFile{}, fmt.Errorf("%w: no release saved format %d", errUnreadable, header.Format)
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
