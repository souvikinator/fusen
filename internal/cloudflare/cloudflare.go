// Package cloudflare publishes pages on the owner's own Cloudflare Worker.
package cloudflare

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

var (
	// ErrNotConnected means the owner hasn't run `fusen connect cloudflare` yet.
	ErrNotConnected = errors.New("not set up: run `fusen connect cloudflare` once; it uses your own free Cloudflare account")
	// ErrWorker is the Worker refusing or failing; the message says why.
	ErrWorker = errors.New("cloudflare worker")
	// ErrLost means the Worker no longer knows fusen's secret.
	ErrLost = errors.New("your Worker no longer knows fusen (deleted, or deployed with another secret): " +
		"run `fusen connect cloudflare` again")
	// ErrNoBlob means the Worker doesn't have the file asked for.
	ErrNoBlob = errors.New("the Worker doesn't have this file")
	// ErrOldWorker means the Worker was deployed by a fusen whose pages had no files, and would drop them.
	ErrOldWorker = errors.New("it is from an older fusen and would drop photos; run `fusen connect cloudflare` again")
)

// The kinds of blob a page's lists name: immutable files, each named by the sha256 of its bytes.
const (
	BlobReadings = "readings"
	BlobPhotos   = "photos"
)

const (
	callTimeout   = 20 * time.Second
	uploadTimeout = 2 * time.Minute
	maxErrorBytes = 4 << 10
)

// Connection is the owner's Worker: where it is, and the secret it knows fusen by.
type Connection struct {
	Name        string `json:"name"`
	URL         string `json:"url"`
	Secret      string `json:"-"`
	AccountID   string `json:"accountId,omitempty"`
	AccountName string `json:"accountName,omitempty"`
}

// Account is the Cloudflare account the Worker lives in, as the owner would say it.
func (c *Connection) Account() string {
	if c.AccountName == "" {
		return "your Cloudflare account"
	}
	return c.AccountName
}

// Host is the Worker's host name, for the owner to recognise it by.
func (c *Connection) Host() string { return HostOf(c.URL) }

// HostOf is the host name in link, or link itself when it has none.
func HostOf(link string) string {
	parsed, err := url.Parse(link)
	if err == nil && parsed.Host != "" {
		return parsed.Host
	}
	return link
}

// secretFile is where the connection's secret is kept, beside file.
func secretFile(file string) string { return strings.TrimSuffix(file, filepath.Ext(file)) + ".secret" }

// Load reads the connection from file and its secret from beside it.
func Load(file string) (Connection, error) {
	raw, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return Connection{}, ErrNotConnected
	}
	if err != nil {
		return Connection{}, fmt.Errorf("read cloudflare connection: %w", err)
	}
	var conn Connection
	err = json.Unmarshal(raw, &conn)
	if err != nil {
		return Connection{}, fmt.Errorf("read %s: %w", file, err)
	}
	// Without its file the secret is empty, which is not connected.
	secret, _, err := safefile.Read(secretFile(file))
	if err != nil {
		return Connection{}, fmt.Errorf("read cloudflare connection: %w", err)
	}
	conn.Secret = strings.TrimSpace(string(secret))
	if conn.URL == "" || conn.Secret == "" {
		return Connection{}, ErrNotConnected
	}
	return conn, nil
}

// Save writes the connection and its secret to private files.
func Save(file string, conn *Connection) error {
	raw, err := json.MarshalIndent(conn, "", "  ")
	if err != nil {
		return fmt.Errorf("save cloudflare connection: %w", err)
	}
	err = writeFiles(file, append(raw, '\n'), conn.Secret)
	if err != nil {
		return fmt.Errorf("save cloudflare connection: %w", err)
	}
	return nil
}

func writeFiles(file string, raw []byte, secret string) error {
	err := safefile.WritePrivate(secretFile(file), []byte(secret+"\n"))
	if err != nil {
		return err
	}
	return safefile.WritePrivate(file, raw)
}

// Forget deletes the connection's files.
func Forget(file string) error {
	var failed []error
	for _, each := range []string{file, secretFile(file)} {
		err := os.Remove(each)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			failed = append(failed, err)
		}
	}
	err := errors.Join(failed...)
	if err != nil {
		return fmt.Errorf("forget cloudflare connection: %w", err)
	}
	return nil
}

// Page is a published version going up to the Worker.
type Page struct {
	ID            string
	Token         string
	Title         string
	Version       int
	ExpiresAt     *time.Time
	Shell         []byte
	Content       []byte
	ShellPolicy   string
	ContentPolicy string
	// Source is the state of the page's source the version was packed from, and Places those of its threads there.
	// FileCheck is the version's check of that state's file.
	Source    string
	FileCheck string
	Threads   []store.Thread
	Places    map[string]store.Place
}

type pageMeta struct {
	Token         string                 `json:"token"`
	Title         string                 `json:"title"`
	Version       int                    `json:"version"`
	PublishedAt   time.Time              `json:"publishedAt"`
	ExpiresAt     *time.Time             `json:"expiresAt"`
	ShellPolicy   string                 `json:"shellPolicy"`
	ContentPolicy string                 `json:"contentPolicy"`
	Source        string                 `json:"source"`
	FileCheck     string                 `json:"fileCheck"`
	Threads       []store.Thread         `json:"threads"`
	Places        map[string]store.Place `json:"places"`
}

// Entry is a comment change or phone action waiting on the Worker for fusen to take.
type Entry struct {
	ID        string          `json:"id"`
	PageID    string          `json:"pageId"`
	ParentID  string          `json:"parentId"`
	Author    string          `json:"author"`
	GuestID   string          `json:"guestId"`
	GuestName string          `json:"guestName"`
	Body      string          `json:"body"`
	Anchor    json.RawMessage `json:"anchor"`
	CreatedAt time.Time       `json:"createdAt"`
	Deleted   bool            `json:"deleted"`
	Withdrawn bool            `json:"withdrawn"`
	Ask       bool            `json:"ask"`
	Private   bool            `json:"private"`
	Kind      string          `json:"kind"`
	Target    string          `json:"target"`
	Place     *store.Place    `json:"place"`
	Photo     *store.Photo    `json:"photo"`
}

// SyncRequest acknowledges taken entries and sends the Worker what changed here.
type SyncRequest struct {
	Instance int64                             `json:"instance"`
	Ack      int64                             `json:"ack"`
	Threads  map[string][]store.Thread         `json:"threads"`
	Places   map[string]map[string]store.Place `json:"places"`
	People   map[string][]people.Person        `json:"people"`
	Agents   map[string]Agent                  `json:"agents"`
	Limits   config.Limits                     `json:"limits"`
}

// Agent is a page's agent session state, for the owner's phone.
type Agent struct {
	State sessions.State `json:"state"`
	Label string         `json:"label,omitempty"`
}

// SyncResponse is the waiting entries and who has each page open on the Worker.
type SyncResponse struct {
	Instance int64                      `json:"instance"`
	Entries  []Entry                    `json:"entries"`
	Rev      int64                      `json:"rev"`
	Pages    []string                   `json:"pages"`
	People   map[string][]people.Person `json:"people"`
	// Missing are the pages whose lists the Worker did not take: they name a blob it doesn't have.
	Missing []string `json:"missing"`
}

// BlobIDs are the ids of a page's blobs, by kind.
type BlobIDs struct {
	Readings []string `json:"readings"`
	Photos   []string `json:"photos"`
}

// Info is what the Worker says about itself.
type Info struct {
	Version string `json:"version"`
}

// PageLink is a page's link on the Worker.
type PageLink struct {
	PageID string `json:"pageId"`
	Title  string `json:"title"`
	Link   string `json:"link"`
}

// Client talks to the owner's Worker.
type Client struct {
	conn Connection
	http *http.Client
}

// NewClient returns a client for the Worker at conn.
func NewClient(conn *Connection) *Client {
	return &Client{conn: *conn, http: &http.Client{}}
}

// Connection is the Worker this client talks to.
func (c *Client) Connection() Connection { return c.conn }

// Info asks the Worker its version; a 401 or 404 means ErrLost.
func (c *Client) Info(ctx context.Context) (Info, error) {
	var info Info
	err := c.call(ctx, http.MethodGet, "/_owner/info", nil, &info)
	var answer *refused
	if errors.As(err, &answer) && (answer.status == http.StatusUnauthorized || answer.status == http.StatusNotFound) {
		return info, fmt.Errorf("%w at %s", ErrLost, c.conn.Host())
	}
	return info, err
}

// Put publishes the page, or its new version, on the Worker.
func (c *Client) Put(ctx context.Context, page *Page) error {
	meta, err := json.Marshal(pageMeta{
		Token: page.Token, Title: page.Title, Version: page.Version, PublishedAt: time.Now().UTC(),
		ExpiresAt: page.ExpiresAt, ShellPolicy: page.ShellPolicy, ContentPolicy: page.ContentPolicy,
		Source: page.Source, FileCheck: page.FileCheck, Threads: page.Threads, Places: page.Places,
	})
	if err != nil {
		return fmt.Errorf("publish on cloudflare: %w", err)
	}
	upload := newForm()
	upload.add("meta", "", "application/json", meta)
	upload.add("shell", "shell.html", "text/html", page.Shell)
	upload.add("content", "content.html", "text/html", page.Content)
	body, contentType, err := upload.close()
	if err != nil {
		return fmt.Errorf("publish on cloudflare: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, uploadTimeout)
	defer cancel()
	return c.send(ctx, http.MethodPut, pagePath(page.ID), body, contentType, nil)
}

// SetExpiry changes when the page's link stops working; nil means never.
func (c *Client) SetExpiry(ctx context.Context, pageID string, expiresAt *time.Time) error {
	return c.call(ctx, http.MethodPatch, pagePath(pageID), map[string]any{"expiresAt": expiresAt}, nil)
}

// Delete takes the page and its guest comments down from the Worker.
func (c *Client) Delete(ctx context.Context, pageID string) error {
	return c.call(ctx, http.MethodDelete, pagePath(pageID), nil, nil)
}

// SetPhone makes the first device to open the page with the code hashing to codeHash its owner.
func (c *Client) SetPhone(ctx context.Context, pageID, codeHash string) error {
	return c.call(ctx, http.MethodPut, pagePath(pageID)+"/phone", map[string]any{"codeHash": codeHash}, nil)
}

// DropPhone turns the page's phone link off.
func (c *Client) DropPhone(ctx context.Context, pageID string) error {
	return c.call(ctx, http.MethodDelete, pagePath(pageID)+"/phone", nil, nil)
}

// Sync trades this side's news for the Worker's.
func (c *Client) Sync(ctx context.Context, req *SyncRequest) (SyncResponse, error) {
	var out SyncResponse
	err := c.call(ctx, http.MethodPost, "/_owner/sync", req, &out)
	return out, err
}

// Blobs is what the Worker has of a page's blobs.
func (c *Client) Blobs(ctx context.Context, pageID string) (BlobIDs, error) {
	var out BlobIDs
	err := c.call(ctx, http.MethodGet, pagePath(pageID)+"/blobs", nil, &out)
	// The Worker answers this for a page it doesn't know, so only one without the route says there is none.
	var answer *refused
	if errors.As(err, &answer) && answer.status == http.StatusNotFound {
		return out, fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), ErrOldWorker)
	}
	return out, err
}

// PutBlob gives the Worker a blob of a page.
func (c *Client) PutBlob(ctx context.Context, pageID, kind, id string, data []byte) error {
	ctx, cancel := context.WithTimeout(ctx, uploadTimeout)
	defer cancel()
	return c.send(ctx, http.MethodPut, blobPath(pageID, kind, id), bytes.NewReader(data), "application/octet-stream", nil)
}

// blobBytes is the most a blob of this kind may hold. It must match BLOB_BYTES in web/worker/rules.js.
func blobBytes(kind string) int {
	limits := web.Limits()
	return map[string]int{BlobReadings: limits.ReadingKilobytes, BlobPhotos: limits.PhotoKilobytes}[kind] * 1024
}

// Blob gets a blob of a page from the Worker; ErrNoBlob means it doesn't have it.
func (c *Client) Blob(ctx context.Context, pageID, kind, id string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, uploadTimeout)
	defer cancel()
	resp, err := c.exchange(ctx, http.MethodGet, blobPath(pageID, kind, id), nil, "")
	var answer *refused
	if errors.As(err, &answer) && answer.status == http.StatusNotFound {
		return nil, ErrNoBlob
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	// One byte past the cap is kept, so the size checks of whoever asked refuse a blob that is too big. Cut to the cap,
	// it would pass them.
	data, err := io.ReadAll(io.LimitReader(resp.Body, int64(blobBytes(kind))+1))
	if err != nil {
		return nil, fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), err)
	}
	return data, nil
}

func pagePath(pageID string) string { return "/_owner/pages/" + url.PathEscape(pageID) }

func blobPath(pageID, kind, id string) string {
	return pagePath(pageID) + "/blobs/" + kind + "/" + url.PathEscape(id)
}

func (c *Client) call(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	contentType := ""
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return fmt.Errorf("%w: %w", ErrWorker, err)
		}
		body, contentType = bytes.NewReader(raw), "application/json"
	}
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	return c.send(ctx, method, path, body, contentType, out)
}

func (c *Client) send(ctx context.Context, method, path string, body io.Reader, contentType string, out any) error {
	resp, err := c.exchange(ctx, method, path, body, contentType)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if out == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	err = json.NewDecoder(resp.Body).Decode(out)
	if err != nil {
		return fmt.Errorf("%w at %s: unreadable answer: %w", ErrWorker, c.conn.Host(), err)
	}
	return nil
}

// exchange sends a request and returns the answer of one that went well, for the caller to close.
func (c *Client) exchange(ctx context.Context, method, path string, body io.Reader, contentType string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.conn.URL+path, body)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrWorker, err)
	}
	req.Header.Set("Authorization", "Bearer "+c.conn.Secret)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), err)
	}
	if resp.StatusCode/100 != 2 {
		why := refusal(resp)
		_ = resp.Body.Close()
		return nil, fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), &refused{status: resp.StatusCode, why: why})
	}
	return resp, nil
}

type refused struct {
	status int
	why    string
}

func (r *refused) Error() string { return r.why }

func refusal(resp *http.Response) string {
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxErrorBytes))
	var answer struct {
		Error string `json:"error"`
	}
	if err == nil && json.Unmarshal(raw, &answer) == nil && answer.Error != "" {
		return answer.Error
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return "it doesn't know fusen's secret; run `fusen connect cloudflare` again"
	}
	return strings.TrimSpace(resp.Status)
}
