package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/store"
)

// cloudLists are what a page's link on the Worker shows beside the page: its threads and the copy's places of them.
type cloudLists struct {
	Threads []store.Thread         `json:"threads"`
	Places  map[string]store.Place `json:"places"`
}

// workerLists are the lists that go to the Worker, with the places picked from the given ones.
func (s *Server) workerLists(pageID string, places map[string]store.Place) cloudLists {
	record, ok := s.store.CloudflareOf(pageID)
	threads := s.sharedThreads(pageID, ok && record.Phone != "")
	return cloudLists{Threads: threads, Places: placesOf(threads, places)}
}

type blobRef struct{ kind, id string }

func (l *cloudLists) named() map[blobRef]bool {
	named := map[blobRef]bool{}
	for _, place := range l.Places {
		if place.Reading != "" {
			named[blobRef{cloudflare.BlobReadings, place.Reading}] = true
		}
	}
	for i := range l.Threads {
		for _, message := range l.Threads[i].Messages() {
			if message.Photo != nil {
				named[blobRef{cloudflare.BlobPhotos, message.Photo.ID}] = true
			}
			for _, change := range message.Changes {
				named[blobRef{cloudflare.BlobPhotos, change.Photo.ID}] = true
			}
		}
	}
	return named
}

// sendBlobs puts on the Worker what a page's lists name and it doesn't have, since it takes no list before that.
func (s *Server) sendBlobs(ctx context.Context, client *cloudflare.Client, pageID string, lists *cloudLists) error {
	named := lists.named()
	if len(named) == 0 {
		return nil
	}
	there, err := client.Blobs(ctx, pageID)
	if err != nil {
		return err
	}
	for _, id := range there.Readings {
		delete(named, blobRef{cloudflare.BlobReadings, id})
	}
	for _, id := range there.Photos {
		delete(named, blobRef{cloudflare.BlobPhotos, id})
	}
	read := map[string]func(pageID, id string) ([]byte, error){
		cloudflare.BlobReadings: s.store.ReadReading, cloudflare.BlobPhotos: s.store.ReadPhoto,
	}
	for blob := range named {
		data, err := read[blob.kind](pageID, blob.id)
		if err != nil {
			return fmt.Errorf("send page %s to the Worker: %w", pageID, err)
		}
		err = client.PutBlob(ctx, pageID, blob.kind, blob.id, data)
		if err != nil {
			return err
		}
	}
	return nil
}

// sendVersion publishes a version with its lists and what they name. No sync sends the page meanwhile.
func (s *Server) sendVersion(ctx context.Context, client *cloudflare.Client, page *cloudflare.Page) error {
	unlock := s.cloudSync.lists.lock(page.ID)
	defer unlock()
	// The version is not saved yet, so these are the places of the state it was packed from, not the copy's.
	lists := s.workerLists(page.ID, s.store.PlacesOn(page.ID, page.Source))
	page.Threads, page.Places = lists.Threads, lists.Places
	err := s.sendBlobs(ctx, client, page.ID, &lists)
	if err != nil {
		return err
	}
	return client.Put(ctx, page)
}

// fetchBlob gets a file a guest sent. One the Worker doesn't have is a refusal, not a failure to try again.
func fetchBlob(ctx context.Context, client *cloudflare.Client, pageID, kind, id string) ([]byte, error) {
	data, err := client.Blob(ctx, pageID, kind, id)
	if errors.Is(err, cloudflare.ErrNoBlob) {
		return nil, errorf(http.StatusNotFound, "%v", err)
	}
	return data, err
}
