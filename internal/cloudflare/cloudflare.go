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
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/presence"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/store"
)

var (
	// ErrNotConnected means the owner hasn't run `fusen connect cloudflare` yet.
	ErrNotConnected = errors.New("not set up: run `fusen connect cloudflare` once; it uses your own free Cloudflare account")
	// ErrWorker is the Worker refusing or failing; the message says why.
	ErrWorker = errors.New("cloudflare worker")
	// ErrLost means the Worker no longer knows fusen's secret.
	ErrLost = errors.New("your Worker no longer knows fusen (deleted, or deployed with another secret): " +
		"run `fusen connect cloudflare` again")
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

// olderFile is how files saved before the secret moved to its own file kept it.
type olderFile struct {
	Secret string `json:"secret"`
}

// SecretFile is where the connection's secret is kept, beside file.
func SecretFile(file string) string { return strings.TrimSuffix(file, filepath.Ext(file)) + ".secret" }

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
	conn.Secret, err = loadSecret(file, raw)
	if err != nil {
		return Connection{}, err
	}
	if conn.URL == "" || conn.Secret == "" {
		return Connection{}, ErrNotConnected
	}
	return conn, nil
}

func loadSecret(file string, raw []byte) (string, error) {
	secret, exists, err := safefile.Read(SecretFile(file))
	if err != nil {
		return "", fmt.Errorf("read cloudflare connection: %w", err)
	}
	if exists {
		return strings.TrimSpace(string(secret)), nil
	}
	var older olderFile
	err = json.Unmarshal(raw, &older)
	if err != nil {
		return "", fmt.Errorf("read %s: %w", file, err)
	}
	return older.Secret, nil
}

// Save writes the connection and its secret to private files.
func Save(file string, conn *Connection) error {
	raw, err := json.MarshalIndent(conn, "", "  ")
	if err != nil {
		return fmt.Errorf("save cloudflare connection: %w", err)
	}
	err = os.MkdirAll(filepath.Dir(file), safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("save cloudflare connection: %w", err)
	}
	err = safefile.Write(SecretFile(file), []byte(conn.Secret+"\n"), safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("save cloudflare connection: %w", err)
	}
	err = safefile.Write(file, append(raw, '\n'), safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("save cloudflare connection: %w", err)
	}
	return nil
}

// Forget deletes the connection's files.
func Forget(file string) error {
	var failed []error
	for _, each := range []string{file, SecretFile(file)} {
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
	Threads       []store.Thread
}

type pageMeta struct {
	Token         string         `json:"token"`
	Title         string         `json:"title"`
	Version       int            `json:"version"`
	PublishedAt   time.Time      `json:"publishedAt"`
	ExpiresAt     *time.Time     `json:"expiresAt"`
	ShellPolicy   string         `json:"shellPolicy"`
	ContentPolicy string         `json:"contentPolicy"`
	Threads       []store.Thread `json:"threads"`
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
}

// SyncRequest acknowledges taken entries and sends the Worker what changed here.
type SyncRequest struct {
	Instance int64                      `json:"instance"`
	Ack      int64                      `json:"ack"`
	Threads  map[string][]store.Thread  `json:"threads"`
	People   map[string][]people.Person `json:"people"`
	Agents   map[string]Agent           `json:"agents"`
	Limits   config.Limits              `json:"limits"`
}

// Agent is a page's agent session state, for the owner's phone.
type Agent struct {
	State presence.State `json:"state"`
	Label string         `json:"label,omitempty"`
}

// SyncResponse is the waiting entries and who has each page open on the Worker.
type SyncResponse struct {
	Instance int64                      `json:"instance"`
	Entries  []Entry                    `json:"entries"`
	Rev      int64                      `json:"rev"`
	Pages    []string                   `json:"pages"`
	People   map[string][]people.Person `json:"people"`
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
		Threads: page.Threads,
	})
	if err != nil {
		return fmt.Errorf("publish on cloudflare: %w", err)
	}
	body, contentType, err := pageForm(meta, page.Shell, page.Content)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, uploadTimeout)
	defer cancel()
	return c.send(ctx, http.MethodPut, pagePath(page.ID), body, contentType, nil)
}

func pageForm(meta, shell, content []byte) (*bytes.Buffer, string, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	err := form.WriteField("meta", string(meta))
	if err != nil {
		return nil, "", fmt.Errorf("publish on cloudflare: %w", err)
	}
	for _, file := range []struct {
		name string
		data []byte
	}{{"shell", shell}, {"content", content}} {
		var part io.Writer
		part, err = form.CreateFormFile(file.name, file.name+".html")
		if err != nil {
			return nil, "", fmt.Errorf("publish on cloudflare: %w", err)
		}
		_, err = part.Write(file.data)
		if err != nil {
			return nil, "", fmt.Errorf("publish on cloudflare: %w", err)
		}
	}
	err = form.Close()
	if err != nil {
		return nil, "", fmt.Errorf("publish on cloudflare: %w", err)
	}
	return &body, form.FormDataContentType(), nil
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

func pagePath(pageID string) string { return "/_owner/pages/" + url.PathEscape(pageID) }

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
	req, err := http.NewRequestWithContext(ctx, method, c.conn.URL+path, body)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrWorker, err)
	}
	req.Header.Set("Authorization", "Bearer "+c.conn.Secret)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), &refused{status: resp.StatusCode, why: refusal(resp)})
	}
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
