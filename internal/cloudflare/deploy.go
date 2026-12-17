package cloudflare

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"path"
	"strconv"

	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/web"
)

// API is Cloudflare's REST API.
const API = "https://api.cloudflare.com/client/v4"

// ErrCloudflare is Cloudflare's API refusing or failing.
var ErrCloudflare = errors.New("Cloudflare")

var (
	errNoAddress = errors.New("this Cloudflare account has no workers.dev name yet: open the Workers page of " +
		"the dashboard once to choose one, then try again")
	errMigration = errors.New("the Worker has a Durable Object migration this fusen doesn't know")
)

const (
	codeNotFound          = 10007
	codeNotFoundLegacy    = 10090
	codeNotFoundInService = 10092
)

const (
	compatibilityDate = "2025-09-01"
	migrationTag      = "v1"
	pageSize          = 50
	moduleType        = "application/javascript+module"
	textType          = "text/plain"
	unknownAssetType  = "application/null"
	assetsHeaders     = "/_fusen/*\n  Access-Control-Allow-Origin: *\n  X-Content-Type-Options: nosniff\n  Cache-Control: no-cache\n"
)

// Account is a Cloudflare account the owner can deploy to.
type Account struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Identity is who fusen is logged in to Cloudflare as.
type Identity struct {
	Email    string
	Accounts []Account
}

// Worker is the name, fusen version and website Deploy puts up.
type Worker struct {
	Name    string
	Version string
	Site    string
}

// Deployer puts fusen's Worker in the owner's Cloudflare account.
type Deployer struct {
	api    string
	tokens login.Tokens
	http   *http.Client
}

// NewDeployer returns a Deployer that calls the API at api with the owner's tokens.
func NewDeployer(api string, tokens login.Tokens) *Deployer {
	return &Deployer{api: api, tokens: tokens, http: http.DefaultClient}
}

// Identity is the owner's email and the accounts they can deploy to.
func (d *Deployer) Identity(ctx context.Context) (Identity, error) {
	var user struct {
		Email string `json:"email"`
	}
	err := d.call(ctx, http.MethodGet, "/user", nil, &user)
	if err != nil {
		return Identity{}, err
	}
	identity := Identity{Email: user.Email}
	for page := 1; ; page++ {
		var accounts []Account
		info, err := d.list(ctx, fmt.Sprintf("/accounts?page=%d&per_page=%d", page, pageSize), &accounts)
		if err != nil {
			return Identity{}, err
		}
		identity.Accounts = append(identity.Accounts, accounts...)
		if page >= info.TotalPages {
			return identity, nil
		}
	}
}

// WorkerExists reports whether the account already has a Worker called name.
func (d *Deployer) WorkerExists(ctx context.Context, accountID, name string) (bool, error) {
	_, exists, err := d.migrationTag(ctx, accountID, name)
	return exists, err
}

func (d *Deployer) migrationTag(ctx context.Context, accountID, name string) (tag string, exists bool, err error) {
	var service struct {
		DefaultEnvironment struct {
			Script struct {
				MigrationTag string `json:"migration_tag"`
			} `json:"script"`
		} `json:"default_environment"`
	}
	err = d.call(ctx, http.MethodGet, scriptPath(accountID, name, "services"), nil, &service)
	if isNotFound(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("check whether the Worker %q exists: %w", name, err)
	}
	return service.DefaultEnvironment.Script.MigrationTag, true, nil
}

func scriptPath(accountID, name, kind string) string {
	return "/accounts/" + url.PathEscape(accountID) + "/workers/" + kind + "/" + url.PathEscape(name)
}

// Deploy deploys or updates the Worker with its secret and returns its address.
func (d *Deployer) Deploy(ctx context.Context, accountID string, worker Worker, secret string) (string, error) {
	files, err := makeBundle(worker)
	if err != nil {
		return "", err
	}
	tag, _, err := d.migrationTag(ctx, accountID, worker.Name)
	if err != nil {
		return "", err
	}
	if tag != "" && tag != migrationTag {
		return "", fmt.Errorf("%w (%s): deploy it under another name", errMigration, tag)
	}
	assets, err := d.uploadAssets(ctx, accountID, worker.Name, files.assets)
	if err != nil {
		return "", fmt.Errorf("upload the Worker's files: %w", err)
	}
	err = d.uploadScript(ctx, accountID, worker, secret, &files, assets, tag == "")
	if err != nil {
		return "", fmt.Errorf("deploy the Worker: %w", err)
	}
	return d.address(ctx, accountID, worker.Name)
}

type binding struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	ClassName string `json:"class_name,omitempty"`
	Text      string `json:"text,omitempty"`
}

type migrations struct {
	NewTag string           `json:"new_tag"`
	Steps  []map[string]any `json:"steps"`
}

type metadata struct {
	MainModule         string            `json:"main_module"`
	CompatibilityDate  string            `json:"compatibility_date"`
	Bindings           []binding         `json:"bindings"`
	Migrations         *migrations       `json:"migrations,omitempty"`
	CodeUpdateStrategy map[string]string `json:"code_update_strategy"`
	Assets             map[string]any    `json:"assets"`
}

func (d *Deployer) uploadScript(ctx context.Context, accountID string, worker Worker, secret string, files *bundle, assetsJWT string, migrate bool) error {
	meta := metadata{
		MainModule:        mainModule,
		CompatibilityDate: compatibilityDate,
		Bindings: []binding{
			{Name: "PAGES", Type: "durable_object_namespace", ClassName: "Pages"},
			{Name: "OWNER_SECRET", Type: "secret_text", Text: secret},
			{Name: "FUSEN_VERSION", Type: "plain_text", Text: worker.Version},
		},
		CodeUpdateStrategy: map[string]string{"mode": "immediate"}, // Else a busy Durable Object keeps the old secret for minutes.
		Assets:             map[string]any{"jwt": assetsJWT, "config": map[string]string{"_headers": assetsHeaders}},
	}
	if migrate {
		meta.Migrations = &migrations{NewTag: migrationTag, Steps: []map[string]any{{"new_sqlite_classes": []string{"Pages"}}}}
	}
	encoded, err := json.Marshal(meta)
	if err != nil {
		return fmt.Errorf("encode the Worker's settings: %w", err)
	}
	form := newForm()
	form.add("metadata", "", "application/json", encoded)
	for _, module := range files.modules {
		form.add(module.name, module.name, module.kind, module.data)
	}
	body, kind, err := form.close()
	if err != nil {
		return err
	}
	err = d.send(ctx, http.MethodPut, scriptPath(accountID, worker.Name, "scripts"), body, kind, "", nil)
	if err != nil {
		return err
	}
	return d.call(ctx, http.MethodPost, scriptPath(accountID, worker.Name, "scripts")+"/subdomain",
		map[string]bool{"enabled": true}, nil)
}

type manifestEntry struct {
	Hash string `json:"hash"`
	Size int    `json:"size"`
}

type uploadSession struct {
	JWT     string     `json:"jwt"`
	Buckets [][]string `json:"buckets"`
}

func (d *Deployer) uploadAssets(ctx context.Context, accountID, name string, assets map[string][]byte) (string, error) {
	manifest := map[string]manifestEntry{}
	byHash := map[string]string{}
	for file, data := range assets {
		hash := assetHash(file, data)
		manifest[file] = manifestEntry{Hash: hash, Size: len(data)}
		byHash[hash] = file
	}
	var session uploadSession
	err := d.call(ctx, http.MethodPost, scriptPath(accountID, name, "scripts")+"/assets-upload-session",
		map[string]any{"manifest": manifest}, &session)
	if err != nil {
		return "", err
	}
	completion := session.JWT
	for _, bucket := range session.Buckets {
		form := newForm()
		for _, hash := range bucket {
			file := byHash[hash]
			form.add(hash, hash, assetType(file), []byte(base64.StdEncoding.EncodeToString(assets[file])))
		}
		body, kind, err := form.close()
		if err != nil {
			return "", err
		}
		var uploaded struct {
			JWT string `json:"jwt"`
		}
		err = d.send(ctx, http.MethodPost, "/accounts/"+url.PathEscape(accountID)+"/workers/assets/upload?base64=true",
			body, kind, session.JWT, &uploaded)
		if err != nil {
			return "", err
		}
		if uploaded.JWT != "" {
			completion = uploaded.JWT
		}
	}
	return completion, nil
}

// Same hash as wrangler: base64 content plus extension, 32 hex characters.
func assetHash(file string, data []byte) string {
	sum := sha256.Sum256([]byte(base64.StdEncoding.EncodeToString(data) + path.Ext(file)[1:]))
	return hex.EncodeToString(sum[:])[:32]
}

func assetType(file string) string {
	kind := mime.TypeByExtension(path.Ext(file))
	if kind == "" {
		return unknownAssetType
	}
	return kind
}

func (d *Deployer) address(ctx context.Context, accountID, name string) (string, error) {
	var subdomain struct {
		Subdomain string `json:"subdomain"`
	}
	err := d.call(ctx, http.MethodGet, "/accounts/"+url.PathEscape(accountID)+"/workers/subdomain", nil, &subdomain)
	if isNotFound(err) || (err == nil && subdomain.Subdomain == "") {
		return "", errNoAddress
	}
	if err != nil {
		return "", err
	}
	return "https://" + name + "." + subdomain.Subdomain + ".workers.dev", nil
}

type form struct {
	body   bytes.Buffer
	writer *multipart.Writer
	err    error
}

func newForm() *form {
	f := &form{}
	f.writer = multipart.NewWriter(&f.body)
	return f
}

func (f *form) add(field, filename, kind string, data []byte) {
	if f.err != nil {
		return
	}
	disposition := "form-data; name=" + strconv.Quote(field)
	if filename != "" {
		disposition += "; filename=" + strconv.Quote(filename)
	}
	part, err := f.writer.CreatePart(textproto.MIMEHeader{"Content-Disposition": {disposition}, "Content-Type": {kind}})
	if err == nil {
		_, err = part.Write(data)
	}
	f.err = err
}

func (f *form) close() (io.Reader, string, error) {
	err := errors.Join(f.err, f.writer.Close())
	if err != nil {
		return nil, "", fmt.Errorf("build the upload: %w", err)
	}
	return &f.body, f.writer.FormDataContentType(), nil
}

// Workers can't import JSON, so every module is JavaScript or text.
type bundle struct {
	modules []module
	assets  map[string][]byte
}

type module struct {
	name string
	kind string
	data []byte
}

const mainModule = "worker/index.js"

var workerModules = []string{"overlay/tokens.js", "overlay/colors.js", "overlay/limits.js", "overlay/state.js"}

func makeBundle(worker Worker) (bundle, error) {
	out := bundle{
		modules: []module{{name: "notice.html", kind: textType, data: []byte(web.NoticeTemplate(worker.Site))}},
		assets:  map[string][]byte{"/favicon.svg": web.Logo},
	}
	own, err := fs.Glob(web.Worker, "worker/*.js")
	if err != nil {
		return bundle{}, fmt.Errorf("read the Worker: %w", err)
	}
	for _, name := range own {
		out.modules = append(out.modules, module{name: name, kind: moduleType, data: mustRead(web.Worker, name)})
	}
	for _, name := range workerModules {
		out.modules = append(out.modules, module{name: name, kind: moduleType, data: mustRead(web.Overlay, name)})
	}
	for _, copied := range []struct{ glob, to string }{{"overlay/*.js", "/_fusen/"}, {"vendor/*.js", "/_fusen/vendor/"}} {
		names, err := fs.Glob(web.Overlay, copied.glob)
		if err != nil {
			return bundle{}, fmt.Errorf("read the overlay: %w", err)
		}
		for _, name := range names {
			out.assets[copied.to+path.Base(name)] = mustRead(web.Overlay, name)
		}
	}
	return out, nil
}

func mustRead(files fs.FS, name string) []byte {
	data, err := fs.ReadFile(files, name)
	if err != nil {
		panic(fmt.Sprintf("cloudflare: the embedded %s: %v", name, err))
	}
	return data
}

type apiError struct {
	status   int
	codes    []int
	messages string
}

func (e *apiError) Error() string { return ErrCloudflare.Error() + ": " + e.messages }

func (*apiError) Unwrap() error { return ErrCloudflare }

func isNotFound(err error) bool {
	var refused *apiError
	if !errors.As(err, &refused) {
		return false
	}
	for _, code := range refused.codes {
		if code == codeNotFound || code == codeNotFoundLegacy || code == codeNotFoundInService {
			return true
		}
	}
	return false
}

type envelope struct {
	Success bool            `json:"success"`
	Errors  []apiMessage    `json:"errors"`
	Result  json.RawMessage `json:"result"`
	Info    pageInfo        `json:"result_info"`
}

type apiMessage struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type pageInfo struct {
	TotalPages int `json:"total_pages"`
}

func (d *Deployer) call(ctx context.Context, method, route string, payload, out any) error {
	var body io.Reader
	kind := ""
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return fmt.Errorf("encode the request to Cloudflare: %w", err)
		}
		body, kind = bytes.NewReader(encoded), "application/json"
	}
	return d.send(ctx, method, route, body, kind, "", out)
}

func (d *Deployer) list(ctx context.Context, route string, out any) (pageInfo, error) {
	answer, err := d.do(ctx, http.MethodGet, route, nil, "", "")
	if err != nil {
		return pageInfo{}, err
	}
	return answer.Info, decodeResult(answer, out)
}

func (d *Deployer) send(ctx context.Context, method, route string, body io.Reader, kind, bearer string, out any) error {
	answer, err := d.do(ctx, method, route, body, kind, bearer)
	if err != nil {
		return err
	}
	return decodeResult(answer, out)
}

func decodeResult(answer envelope, out any) error {
	if out == nil {
		return nil
	}
	err := json.Unmarshal(answer.Result, out)
	if err != nil {
		return fmt.Errorf("%w answered something unexpected: %w", ErrCloudflare, err)
	}
	return nil
}

func (d *Deployer) do(ctx context.Context, method, route string, body io.Reader, kind, bearer string) (envelope, error) {
	if bearer == "" {
		tok, err := d.tokens.Token(ctx)
		if err != nil {
			return envelope{}, err
		}
		bearer = tok
	}
	req, err := http.NewRequestWithContext(ctx, method, d.api+route, body)
	if err != nil {
		return envelope{}, fmt.Errorf("ask Cloudflare: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	if kind != "" {
		req.Header.Set("Content-Type", kind)
	}
	resp, err := d.http.Do(req)
	if err != nil {
		return envelope{}, fmt.Errorf("%w didn't answer: %w", ErrCloudflare, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return envelope{}, fmt.Errorf("%w didn't answer in full: %w", ErrCloudflare, err)
	}
	var answer envelope
	err = json.Unmarshal(raw, &answer)
	if err != nil {
		return envelope{}, &apiError{status: resp.StatusCode, messages: fmt.Sprintf("%s: %.200s", resp.Status, raw)}
	}
	if !answer.Success || resp.StatusCode >= http.StatusBadRequest {
		return envelope{}, apiRefusal(resp.StatusCode, answer.Errors)
	}
	return answer, nil
}

func apiRefusal(status int, messages []apiMessage) error {
	refused := &apiError{status: status, messages: http.StatusText(status)}
	var text []byte
	for i, message := range messages {
		refused.codes = append(refused.codes, message.Code)
		if i > 0 {
			text = append(text, "; "...)
		}
		text = fmt.Appendf(text, "%s (%d)", message.Message, message.Code)
	}
	if len(text) > 0 {
		refused.messages = string(text)
	}
	if status == http.StatusUnauthorized {
		refused.messages += ": run `fusen connect cloudflare` to log in again"
	}
	return refused
}
