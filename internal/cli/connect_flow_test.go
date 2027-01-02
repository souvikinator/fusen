package cli

import (
	"bytes"
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/login"
)

var (
	errWorkerDown = errors.New("answered 500")
	errNetwork    = errors.New("network is down")
)

var (
	work = cloudflare.Identity{Email: "me@work.com", Accounts: []cloudflare.Account{{ID: "w1", Name: "Work Account"}}}
	two  = cloudflare.Identity{Email: "me@both.com", Accounts: []cloudflare.Account{{ID: "b1", Name: "One"}, {ID: "b2", Name: "Two"}}}
)

type deployCall struct {
	accountID string
	worker    cloudflare.Worker
	secret    string
}

type fakeDeployer struct {
	mu        sync.Mutex
	identity  cloudflare.Identity
	address   string
	taken     []string
	failCheck error
	checks    []string
	deploys   []deployCall
}

func (f *fakeDeployer) Identity(ctx context.Context) (cloudflare.Identity, error) {
	err := ctx.Err()
	if err != nil {
		return cloudflare.Identity{}, err
	}
	return f.identity, nil
}

func (f *fakeDeployer) WorkerExists(_ context.Context, accountID, name string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.checks = append(f.checks, accountID+"/"+name)
	if f.failCheck != nil {
		return false, f.failCheck
	}
	return slices.Contains(f.taken, name), nil
}

func (f *fakeDeployer) Deploy(_ context.Context, accountID string, worker cloudflare.Worker, secret string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deploys = append(f.deploys, deployCall{accountID: accountID, worker: worker, secret: secret})
	return f.address, nil
}

type scriptedAsker struct {
	answers  []string
	asked    []string
	labels   [][]string
	rejected []error
}

var errScriptRanOut = errors.New("the test script has no answer left")

func (s *scriptedAsker) next(title string) (string, error) {
	s.asked = append(s.asked, title)
	if len(s.answers) == 0 {
		return "", errScriptRanOut
	}
	answer := s.answers[0]
	s.answers = s.answers[1:]
	return answer, nil
}

func (s *scriptedAsker) choose(_ context.Context, title string, labels []string) (int, error) {
	s.labels = append(s.labels, labels)
	answer, err := s.next(title)
	if err != nil {
		return 0, err
	}
	number, err := strconv.Atoi(answer)
	if err != nil {
		return 0, err
	}
	return number - 1, nil
}

func (s *scriptedAsker) text(_ context.Context, title, fallback string, valid func(string) error) (string, error) {
	s.asked = append(s.asked, title)
	for len(s.answers) > 0 {
		answer := s.answers[0]
		s.answers = s.answers[1:]
		if answer == "" {
			answer = fallback
		}
		invalid := valid(answer)
		if invalid == nil {
			return answer, nil
		}
		s.rejected = append(s.rejected, invalid)
	}
	return "", errScriptRanOut
}

func (s *scriptedAsker) confirm(_ context.Context, title string, fallback bool) (bool, error) {
	answer, err := s.next(title)
	if answer == "" {
		return fallback, err
	}
	return answer == "y", err
}

type connectWorld struct {
	c      *connector
	ask    *scriptedAsker
	spins  []string
	out    *bytes.Buffer
	cf     *fakeDeployer
	server *atomic.Int32
}

func newConnectWorld(t *testing.T, answers []string, terminal bool, identity cloudflare.Identity) *connectWorld {
	t.Helper()
	home := t.TempDir()
	cfg, err := config.FromEnv(func(name string) string {
		if name == "FUSEN_HOME" {
			return t.TempDir()
		}
		return ""
	}, home)
	if err != nil {
		t.Fatal(err)
	}
	failures := &atomic.Int32{}
	fake := &fakeDeployer{identity: identity, address: "https://fusen.me.workers.dev"}
	var out bytes.Buffer
	ask := &scriptedAsker{answers: answers}
	env := Env{StdinIsTerminal: terminal, Stdout: &out, StdoutIsTerminal: terminal, Home: home, Version: "test", Site: "https://fusen.example/"}
	a := &app{cfg: cfg, env: env, logins: login.New(cfg, nil, func(string) string { return "" })}
	world := &connectWorld{ask: ask}
	a.spin = func(ctx context.Context, title string, work func(context.Context) error) error {
		world.spins = append(world.spins, title)
		return work(ctx)
	}
	world.c = &connector{
		a:        a,
		deployer: fake,
		ask:      ask,
		wait:     healthWait{every: time.Millisecond, upTo: 50 * time.Millisecond},
		ping: func(context.Context, *cloudflare.Connection) error {
			if failures.Add(-1) >= 0 {
				return errWorkerDown
			}
			return nil
		},
	}
	world.out, world.cf, world.server = &out, fake, failures
	return world
}

func (w *connectWorld) saved(t *testing.T) cloudflare.Connection {
	t.Helper()
	conn, err := cloudflare.Load(w.c.a.cfg.CloudflareFile())
	if err != nil {
		t.Fatal(err)
	}
	return conn
}

func (w *connectWorld) saveConnection(t *testing.T, conn *cloudflare.Connection) {
	t.Helper()
	err := cloudflare.Save(w.c.a.cfg.CloudflareFile(), conn)
	if err != nil {
		t.Fatal(err)
	}
}

func TestConnectWithOneAccountPicksItWithoutAsking(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"my-notes", "y"}, true, work)
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	conn := w.saved(t)
	if conn.Name != "my-notes" || conn.AccountID != "w1" || conn.AccountName != "Work Account" || conn.URL != "https://fusen.me.workers.dev" {
		t.Errorf("saved: %+v", conn)
	}
	want := "Cloudflare account: Work Account (me@work.com)\nDeploying \"my-notes\" to Work Account…\n"
	if !strings.Contains(w.out.String(), want) {
		t.Errorf("transcript:\n%s", w.out)
	}
	if !slices.Equal(w.ask.asked, []string{"Worker name", "Deploy \"my-notes\" to Work Account?"}) {
		t.Errorf("asked: %q", w.ask.asked)
	}
	if len(w.cf.deploys) != 1 {
		t.Fatalf("deploys: %+v", w.cf.deploys)
	}
	deploy := w.cf.deploys[0]
	if deploy.accountID != "w1" || deploy.secret != conn.Secret || deploy.secret == "" ||
		deploy.worker != (cloudflare.Worker{Name: "my-notes", Version: "test", Site: "https://fusen.example/"}) {
		t.Errorf("deploy: %+v", deploy)
	}
}

func TestConnectDeclinedDeploysNothing(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"", "n"}, true, work)
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	if len(w.cf.deploys) != 0 {
		t.Error("deployed after a no")
	}
	_, err = cloudflare.Load(w.c.a.cfg.CloudflareFile())
	if !errors.Is(err, cloudflare.ErrNotConnected) {
		t.Errorf("saved after a no: %v", err)
	}
	if !strings.Contains(w.out.String(), "Nothing was deployed.") {
		t.Errorf("transcript:\n%s", w.out)
	}
}

func TestConnectAsksWhichOfSeveralAccounts(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"2", "Bad Name", "reviews", "y"}, true, two)
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	conn := w.saved(t)
	if conn.AccountID != "b2" || conn.Name != "reviews" || conn.AccountName != "Two" {
		t.Errorf("saved: %+v", conn)
	}
	wantLabels := []string{"One  (b1)", "Two  (b2)"}
	if len(w.ask.labels) != 1 || !slices.Equal(w.ask.labels[0], wantLabels) {
		t.Errorf("labels: %q", w.ask.labels)
	}
	if len(w.ask.rejected) != 1 || !errors.Is(w.ask.rejected[0], errWorkerName) {
		t.Errorf("rejected: %v", w.ask.rejected)
	}
	if w.cf.deploys[0].accountID != "b2" {
		t.Errorf("deploy: %+v", w.cf.deploys)
	}
}

func TestConnectWithFlagsAsksNothing(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, two)
	err := w.c.connect(context.Background(), connectFlags{account: "b1", name: "fusen", yes: true})
	if err != nil {
		t.Fatal(err)
	}
	if w.saved(t).AccountID != "b1" || len(w.ask.asked) != 0 {
		t.Errorf("saved %+v, asked %q", w.saved(t), w.ask.asked)
	}
}

func TestConnectUnknownAccountListsTheOnesItCanUse(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, two)
	err := w.c.connect(context.Background(), connectFlags{account: "nope", name: "fusen", yes: true})
	if !errors.Is(err, errUnknownAcct) || !strings.Contains(err.Error(), "b1  One") || !strings.Contains(err.Error(), "b2  Two") {
		t.Errorf("err = %v", err)
	}
	if len(w.cf.deploys) != 0 {
		t.Error("deployed")
	}
}

func TestConnectWithoutATerminalAndWithoutFlagsExplains(t *testing.T) {
	t.Parallel()
	several := newConnectWorld(t, nil, false, two)
	err := several.c.connect(context.Background(), connectFlags{})
	if !errors.Is(err, errNotAsking) || !strings.Contains(err.Error(), "--account") || !strings.Contains(err.Error(), "b2  Two") {
		t.Errorf("accounts: %v", err)
	}
	named := newConnectWorld(t, nil, false, work)
	err = named.c.connect(context.Background(), connectFlags{})
	if !errors.Is(err, errNotAsking) || !strings.Contains(err.Error(), "--name") {
		t.Errorf("name: %v", err)
	}
	confirm := newConnectWorld(t, nil, false, work)
	err = confirm.c.connect(context.Background(), connectFlags{name: "fusen"})
	if !errors.Is(err, errNotAsking) || !strings.Contains(err.Error(), "--yes") {
		t.Errorf("confirm: %v", err)
	}
	none := newConnectWorld(t, nil, false, cloudflare.Identity{Email: "me@none.com"})
	err = none.c.connect(context.Background(), connectFlags{})
	if !errors.Is(err, errNoAccounts) {
		t.Errorf("no accounts: %v", err)
	}
	for _, w := range []*connectWorld{several, named, confirm, none} {
		if len(w.cf.deploys) != 0 {
			t.Error("deployed without being able to ask")
		}
	}
}

func TestConnectAgainUsesTheSavedAccount(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"y"}, true, two)
	w.saveConnection(t, &cloudflare.Connection{Name: "reviews", URL: "https://old", Secret: "s", AccountID: "b2", AccountName: "Two"})
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	transcript := w.out.String()
	if len(w.ask.asked) != 1 || !strings.HasPrefix(w.ask.asked[0], "Deploy ") || !strings.Contains(transcript, "Worker: reviews\n") {
		t.Errorf("transcript:\n%s\nasked: %q", transcript, w.ask.asked)
	}
	if len(w.cf.deploys) != 1 || w.cf.deploys[0].accountID != "b2" || w.cf.deploys[0].secret != "s" {
		t.Errorf("deploys: %+v", w.cf.deploys)
	}
	conn := w.saved(t)
	if conn.Secret != "s" || conn.Name != "reviews" || conn.URL != "https://fusen.me.workers.dev" {
		t.Errorf("saved: %+v", conn)
	}
}

func TestConnectAgainRefusesWhenTheLoginLostTheAccount(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"y"}, true, work)
	w.saveConnection(t, &cloudflare.Connection{Name: "reviews", URL: "https://old", Secret: "s", AccountID: "h1", AccountName: "Home Account"})
	err := w.c.connect(context.Background(), connectFlags{})
	if !errors.Is(err, errLoggedOutOf) || !strings.Contains(err.Error(), "Home Account") || !strings.Contains(err.Error(), "fusen disconnect cloudflare") {
		t.Errorf("err = %v", err)
	}
	if len(w.cf.deploys) != 0 {
		t.Error("deployed to another account")
	}
	err = w.c.connect(context.Background(), connectFlags{account: "w1"})
	if !errors.Is(err, errOtherAccount) {
		t.Errorf("another account for a connected Worker: %v", err)
	}
}

func TestHealthCheckRetriesUntilTheWorkerAnswers(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, work)
	w.server.Store(3)
	err := w.c.connect(context.Background(), connectFlags{name: "fusen", yes: true})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(w.out.String(), "isn't answering") {
		t.Errorf("transcript:\n%s", w.out)
	}
}

func TestHealthCheckGivesUpWithALinkToTheDashboard(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, work)
	w.server.Store(1 << 20)
	err := w.c.connect(context.Background(), connectFlags{name: "fusen", yes: true})
	if err != nil {
		t.Fatal(err)
	}
	want := "https://dash.cloudflare.com/w1/workers/services/view/fusen/production"
	if !strings.Contains(w.out.String(), "The Worker isn't answering yet") || !strings.Contains(w.out.String(), want) {
		t.Errorf("transcript:\n%s", w.out)
	}
}

func TestWorkerDashboardIsTheWorkersPage(t *testing.T) {
	t.Parallel()
	got := workerDashboard(&cloudflare.Connection{AccountID: "a1", Name: "my-notes"})
	if got != "https://dash.cloudflare.com/a1/workers/services/view/my-notes/production" {
		t.Errorf("got %q", got)
	}
}

func TestConnectFreeNameDeploys(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"", "y"}, true, work)
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(w.cf.checks, []string{"w1/fusen"}) || len(w.cf.deploys) != 1 {
		t.Fatalf("checks %v, deploys %v", w.cf.checks, w.cf.deploys)
	}
}

func TestConnectTakenNameAsksForAnother(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"fusen", "fusen-2", "y"}, true, work)
	w.cf.taken = []string{"fusen"}
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	want := "\"fusen\" is already used in Work Account. Pick another name.\n"
	if !strings.Contains(w.out.String(), want) {
		t.Errorf("transcript:\n%s", w.out)
	}
	if len(w.cf.deploys) != 1 || w.saved(t).Name != "fusen-2" {
		t.Errorf("deploys %d, saved %+v", len(w.cf.deploys), w.saved(t))
	}
}

func TestConnectTakenNameFromFlagsFailsUnlessReplacing(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, work)
	w.cf.taken = []string{"fusen"}
	flags := connectFlags{name: "fusen", yes: true}
	err := w.c.connect(context.Background(), flags)
	var taken *nameTakenError
	if !errors.As(err, &taken) || !strings.Contains(err.Error(), "--replace") {
		t.Errorf("err = %v", err)
	}
	if len(w.cf.deploys) != 0 {
		t.Error("deployed over another Worker")
	}
	flags.replace = true
	err = w.c.connect(context.Background(), flags)
	if err != nil || len(w.cf.deploys) != 1 {
		t.Errorf("with --replace: %v, %v", err, w.cf.deploys)
	}
}

func TestConnectFailedNameCheckStopsBeforeDeploying(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, work)
	w.cf.failCheck = errNetwork
	err := w.c.connect(context.Background(), connectFlags{name: "fusen", yes: true})
	if !errors.Is(err, errNetwork) || strings.Contains(err.Error(), "--replace") {
		t.Errorf("err = %v", err)
	}
	if len(w.cf.deploys) != 0 {
		t.Error("deployed after a check that failed")
	}
}

func TestConnectAgainDoesNotCheckItsOwnName(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"y"}, true, work)
	w.saveConnection(t, &cloudflare.Connection{Name: "reviews", URL: "https://old", Secret: "s", AccountID: "w1", AccountName: "Work Account"})
	w.cf.taken = []string{"reviews"}
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil || len(w.cf.checks) != 0 || len(w.cf.deploys) != 1 {
		t.Errorf("err %v checks %v deploys %v", err, w.cf.checks, w.cf.deploys)
	}
}

func TestConnectShowsProgressForEverySlowStep(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, []string{"", "y"}, true, work)
	err := w.c.connect(context.Background(), connectFlags{})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Finding your Cloudflare accounts…", "Checking the name…", "Uploading the Worker…", "Waiting for the Worker…"}
	if !slices.Equal(w.spins, want) {
		t.Errorf("spins: %q", w.spins)
	}
}

func TestConnectStopsWhenCancelledWhileLookingForAccounts(t *testing.T) {
	t.Parallel()
	w := newConnectWorld(t, nil, false, work)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := w.c.connect(ctx, connectFlags{})
	if !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
}
