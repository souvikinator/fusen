// Package gist publishes a frozen page as a secret GitHub gist.
package gist

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/souvikinator/fusen/internal/login"
)

// ErrGitHub is GitHub refusing a call.
var ErrGitHub = errors.New("GitHub")

// API is GitHub's REST API.
const API = "https://api.github.com"

const maxErrorBytes = 4 << 10

// Request is a page to publish, updating gist ID when it is set.
type Request struct {
	ID          string
	Filename    string
	OldFilename string
	Description string
	HTML        []byte
}

// Published is where the gist is.
type Published struct {
	ID string `json:"id"`
}

// Publisher talks to GitHub as the owner.
type Publisher struct {
	api    string
	tokens login.Tokens
	http   *http.Client
}

// New returns a Publisher that calls the API at api with the owner's tokens.
func New(api string, tokens login.Tokens) *Publisher {
	return &Publisher{api: strings.TrimRight(api, "/"), tokens: tokens, http: http.DefaultClient}
}

// Account is the GitHub login gists are published as.
func (p *Publisher) Account(ctx context.Context) (string, error) {
	var user struct {
		Login string `json:"login"`
	}
	err := p.call(ctx, http.MethodGet, "/user", nil, &user)
	if err != nil {
		return "", err
	}
	if user.Login == "" {
		return "", fmt.Errorf("%w didn't say which account fusen is logged in as", ErrGitHub)
	}
	return user.Login, nil
}

// Delete removes the gist from GitHub.
func (p *Publisher) Delete(ctx context.Context, id string) error {
	err := p.call(ctx, http.MethodDelete, "/gists/"+id, nil, nil)
	if isNotFound(err) {
		return nil
	}
	return err
}

func isNotFound(err error) bool {
	var refused *statusError
	return errors.As(err, &refused) && refused.status == http.StatusNotFound
}

type file struct {
	Content string `json:"content"`
}

type body struct {
	Description string           `json:"description"`
	Public      *bool            `json:"public,omitempty"`
	Files       map[string]*file `json:"files"`
}

// Publish creates or updates the gist, recreating one deleted on GitHub.
func (p *Publisher) Publish(ctx context.Context, req *Request) (Published, error) {
	if req.ID != "" {
		published, err := p.update(ctx, req)
		if !isNotFound(err) {
			return published, err
		}
	}
	return p.create(ctx, req)
}

func (p *Publisher) create(ctx context.Context, req *Request) (Published, error) {
	secret := false
	payload := body{Description: req.Description, Public: &secret, Files: map[string]*file{req.Filename: {Content: string(req.HTML)}}}
	return p.save(ctx, http.MethodPost, "/gists", payload)
}

func (p *Publisher) update(ctx context.Context, req *Request) (Published, error) {
	files := map[string]*file{req.Filename: {Content: string(req.HTML)}}
	if req.OldFilename != "" && req.OldFilename != req.Filename {
		files[req.OldFilename] = nil
	}
	payload := body{Description: req.Description, Files: files}
	return p.save(ctx, http.MethodPatch, "/gists/"+req.ID, payload)
}

func (p *Publisher) save(ctx context.Context, method, path string, payload body) (Published, error) {
	var published Published
	err := p.call(ctx, method, path, payload, &published)
	if err != nil {
		return Published{}, err
	}
	if published.ID == "" {
		return Published{}, fmt.Errorf("%w didn't say which gist it saved", ErrGitHub)
	}
	return published, nil
}

func (p *Publisher) call(ctx context.Context, method, path string, payload, out any) error {
	tok, err := p.tokens.Token(ctx)
	if err != nil {
		return err
	}
	var sent io.Reader
	if payload != nil {
		encoded, encodeErr := json.Marshal(payload)
		if encodeErr != nil {
			return fmt.Errorf("encode gist: %w", encodeErr)
		}
		sent = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.api+path, sent)
	if err != nil {
		return fmt.Errorf("ask GitHub: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-Github-Api-Version", "2022-11-28")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := p.http.Do(req)
	if err != nil {
		return fmt.Errorf("%w didn't answer: %w", ErrGitHub, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusUnauthorized {
		return &statusError{status: resp.StatusCode, refused: p.tokens.Refused()}
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return refusal(resp)
	}
	if out == nil {
		return nil
	}
	err = json.NewDecoder(resp.Body).Decode(out)
	if err != nil {
		return fmt.Errorf("%w answered something unexpected: %w", ErrGitHub, err)
	}
	return nil
}

func refusal(resp *http.Response) error {
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxErrorBytes))
	if err != nil {
		return &statusError{status: resp.StatusCode, message: resp.Status}
	}
	var answer struct {
		Message string `json:"message"`
	}
	message := resp.Status
	if json.Unmarshal(raw, &answer) == nil && answer.Message != "" {
		message = answer.Message
	}
	return &statusError{status: resp.StatusCode, message: message}
}

type statusError struct {
	status  int
	message string
	// refused is what to tell the owner when GitHub no longer takes the token.
	refused error
}

func (e *statusError) Error() string {
	if e.refused != nil {
		return e.refused.Error()
	}
	return ErrGitHub.Error() + ": " + e.message
}

func (e *statusError) Unwrap() []error {
	if e.refused != nil {
		return []error{ErrGitHub, e.refused}
	}
	return []error{ErrGitHub}
}

// Link is the viewer address at viewerBase that shows the gist.
func Link(viewerBase, gistID string) string {
	return strings.TrimRight(viewerBase, "?") + "?" + gistID
}
