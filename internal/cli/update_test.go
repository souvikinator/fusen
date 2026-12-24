package cli

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/update"
)

const (
	oldVersion = "v1.0.0"
	newVersion = "v1.1.0"
	oldProgram = "old program"
	newProgram = "new program"
)

var (
	errFinish    = errors.New("exit status 1")
	errNoStart   = errors.New("nothing started")
	errNoVersion = errors.New("no such program")
)

type fakeReleases struct {
	latest  update.Release
	fetches int
}

func (f *fakeReleases) Latest(context.Context) (update.Release, error) { return f.latest, nil }

func (f *fakeReleases) Fetch(_ context.Context, _ update.Release, _, _, dir string) (string, error) {
	f.fetches++
	file := filepath.Join(dir, "fusen")
	return file, os.WriteFile(file, []byte(newProgram), 0o600)
}

type fakeServer struct {
	log     *[]string
	health  string
	startFn error
	onStop  func()
	ran     string // the path it was started by
}

func (f *fakeServer) StopToUpdate(context.Context) (int, error) {
	*f.log = append(*f.log, "stop")
	if f.onStop != nil {
		f.onStop()
	}
	return 0, client.ErrUnreachable
}

func (f *fakeServer) EnsureRunning(_ context.Context, executable, version string) error {
	f.ran = executable
	*f.log = append(*f.log, "start "+version)
	return f.startFn
}

func (f *fakeServer) Health(context.Context) (client.Health, error) {
	*f.log = append(*f.log, "health")
	return client.Health{Version: f.health}, nil
}

type updateWorld struct {
	u        *updater
	out      *bytes.Buffer
	exe      string
	pages    string
	releases *fakeReleases
	server   *fakeServer
	cf       *fakeDeployer
	log      *[]string
}

type updateOptions struct {
	version   string
	pages     map[string]string // files to put in the pages folder, by path inside it
	connected bool
	terminal  bool
	answers   []string
}

func newUpdateWorld(t *testing.T, opts updateOptions) *updateWorld {
	t.Helper()
	dir := t.TempDir()
	fusenHome := t.TempDir()
	cfg, err := config.FromEnv(func(name string) string {
		if name == "FUSEN_HOME" {
			return fusenHome
		}
		return ""
	}, dir)
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(dir, "fusen")
	err = os.WriteFile(exe, []byte(oldProgram), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	for name, content := range opts.pages {
		file := filepath.Join(store.PagesDir(fusenHome), name)
		err = os.MkdirAll(filepath.Dir(file), 0o700)
		if err != nil {
			t.Fatal(err)
		}
		err = os.WriteFile(file, []byte(content), 0o600)
		if err != nil {
			t.Fatal(err)
		}
	}
	if opts.connected {
		conn := cloudflare.Connection{Name: "fusen", URL: "https://fusen.me.workers.dev", Secret: "s3cret", AccountID: "a1", AccountName: "Home"}
		err = cloudflare.Save(cfg.CloudflareFile(), &conn)
		if err != nil {
			t.Fatal(err)
		}
	}
	var out bytes.Buffer
	var log []string
	deployer := &fakeDeployer{identity: work, address: "https://fusen.me.workers.dev"}
	version := opts.version
	if version == "" {
		version = oldVersion
	}
	a := &app{
		cfg: cfg, spin: plainSpin,
		env: Env{Executable: exe, Version: version, Stdout: &out, StdinIsTerminal: opts.terminal, StdoutIsTerminal: opts.terminal},
	}
	world := &updateWorld{
		out: &out, exe: exe, pages: store.PagesDir(fusenHome), log: &log, cf: deployer,
		releases: &fakeReleases{latest: update.Release{Version: newVersion}},
		server:   &fakeServer{log: &log, health: newVersion},
	}
	world.u = &updater{
		a:        a,
		ask:      &scriptedAsker{answers: opts.answers},
		releases: world.releases,
		server:   world.server,
		worker: &connector{
			a:        a,
			deployer: deployer,
			wait:     healthWait{every: time.Millisecond, upTo: 50 * time.Millisecond},
			ping: func(context.Context, *cloudflare.Connection) error {
				log = append(log, "ping")
				return nil
			},
		},
		runFinish: func(context.Context, string) error { return nil },
		versionOf: func(context.Context, string) (string, error) { return "fusen " + newVersion, nil },
	}
	return world
}

func (w *updateWorld) status(t *testing.T) update.Status {
	t.Helper()
	status, ok, err := update.ReadStatus(w.u.a.cfg.UpdateStatusFile())
	if err != nil || !ok {
		t.Fatalf("status: %+v, %v, %v", status, ok, err)
	}
	return status
}

func hasContent(t *testing.T, file, want string) {
	t.Helper()
	got, err := os.ReadFile(file)
	if err != nil || string(got) != want {
		t.Errorf("%s: %q, %v; want %q", file, got, err, want)
	}
}

func isGone(t *testing.T, files ...string) {
	t.Helper()
	for _, file := range files {
		_, err := os.Stat(file)
		if !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s: %v; want it gone", file, err)
		}
	}
}

func exitCode(t *testing.T, err error) int {
	t.Helper()
	var exit *exitError
	if !errors.As(err, &exit) {
		t.Fatalf("got %v, want an exit code", err)
	}
	return exit.code
}

// The path fusen is started by is the one it puts in the agents' hooks.
func TestUpdateStartsFusenByThePathItsOwnerRunsItBy(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	link := filepath.Join(t.TempDir(), "fusen")
	err := os.Symlink(w.exe, link)
	if err != nil {
		t.Fatal(err)
	}
	w.u.a.env.Executable = link
	finished := ""
	w.u.runFinish = func(_ context.Context, executable string) error {
		finished = executable
		return nil
	}
	err = w.u.run(context.Background(), true)
	if err != nil || finished != link {
		t.Errorf("the new version's steps ran by %q (%v), want %q", finished, err, link)
	}
	hasContent(t, w.exe, newProgram)
	target, err := os.Readlink(link)
	if err != nil || target != w.exe {
		t.Errorf("the link leads to %q (%v), want %q", target, err, w.exe)
	}

	w.u.a.env.Version = newVersion
	err = w.u.finish(context.Background())
	if err != nil || w.server.ran != link {
		t.Errorf("fusen was started by %q (%v), want %q", w.server.ran, err, link)
	}
}

func TestUpdateRefusesADevelopmentBuild(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{version: "dev"})
	err := w.u.run(context.Background(), true)
	if !errors.Is(err, errDevBuild) || w.releases.fetches != 0 {
		t.Errorf("a development build: %v, %d fetches", err, w.releases.fetches)
	}
}

func TestUpdateSaysWhenThisIsTheLatest(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.releases.latest.Version = oldVersion
	err := w.u.run(context.Background(), true)
	if err != nil || !strings.Contains(w.out.String(), "fusen v1.0.0 is the latest.") || w.releases.fetches != 0 {
		t.Errorf("already the latest: %v, %q", err, w.out)
	}
	isGone(t, w.u.a.cfg.UpdateStatusFile())
}

func TestUpdateDeclinedChangesNothing(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{terminal: true, answers: []string{"n"}, pages: seededPages, connected: true})
	err := w.u.run(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"replace the program at", "agent hooks", `redeploy the Worker "fusen" in Home`, "restart fusen", "Cancelled"} {
		if !strings.Contains(w.out.String(), want) {
			t.Errorf("%q missing from:\n%s", want, w.out)
		}
	}
	hasContent(t, w.exe, oldProgram)
	w.hasSeededPages(t)
	isGone(t, w.exe+".prev", w.pages+".prev", w.u.a.cfg.UpdateStatusFile())
	if w.releases.fetches != 0 || len(*w.log) != 0 {
		t.Errorf("declined, yet: %d fetches, %v", w.releases.fetches, *w.log)
	}
}

func TestUpdateWithoutATerminalNeedsYes(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	err := w.u.run(context.Background(), false)
	if !errors.Is(err, errNotAsking) || w.releases.fetches != 0 {
		t.Errorf("no terminal, no --yes: %v, %d fetches", err, w.releases.fetches)
	}
}

func TestUpdateRefusesAFolderItCannotWriteBeforeAsking(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root can write anywhere")
	}
	w := newUpdateWorld(t, updateOptions{terminal: true, answers: []string{"y"}})
	folder := filepath.Dir(w.exe)
	err := os.Chmod(folder, 0o500)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(folder, 0o700) })
	err = w.u.run(context.Background(), false)
	out := w.out.String()
	if err == nil || !strings.Contains(out, "install script") || !strings.Contains(out, folder) {
		t.Errorf("a folder fusen can't write to: %v, %q", err, out)
	}
	if strings.Contains(out, "replace the program at") || w.releases.fetches != 0 || len(*w.log) != 0 {
		t.Errorf("refused, yet: %q, %d fetches, %v", out, w.releases.fetches, *w.log)
	}
	hasContent(t, w.exe, oldProgram)
	status := w.status(t)
	if status.State != update.Failed || !strings.Contains(status.Error, "install script") {
		t.Errorf("status: %+v", status)
	}
}

func TestUpdateSwapsTheProgramAndCleansUp(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.u.runFinish = func(_ context.Context, exe string) error {
		hasContent(t, exe, newProgram)
		hasContent(t, exe+".prev", oldProgram)
		return nil
	}
	err := w.u.run(context.Background(), true)
	if err != nil || !strings.Contains(w.out.String(), "fusen is now v1.1.0.") {
		t.Fatalf("update: %v, %q", err, w.out)
	}
	hasContent(t, w.exe, newProgram)
	isGone(t, w.exe+".prev")
	status := w.status(t)
	if status.State != update.Done || status.To != newVersion {
		t.Errorf("status: %+v", status)
	}
	entries, err := os.ReadDir(filepath.Dir(w.exe))
	if err != nil || len(entries) != 1 {
		t.Errorf("left next to the program: %v, %v", entries, err)
	}
}

func (w *updateWorld) failFinish() {
	w.u.runFinish = func(context.Context, string) error {
		failed := update.Status{To: newVersion, State: update.Failed, Step: stepWorker, Error: "boom", At: time.Now()}
		err := update.WriteStatus(w.u.a.cfg.UpdateStatusFile(), failed)
		if err != nil {
			return err
		}
		return errFinish
	}
}

func TestUpdateRollsBackWhenTheFinishStepFails(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{pages: seededPages, connected: true})
	w.failFinish()
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	want := "Update to v1.1.0 failed at \"update the Worker\": boom. fusen v1.0.0 is back as it was."
	if !strings.Contains(w.out.String(), want) {
		t.Errorf("missing %q in %q", want, w.out)
	}
	hasContent(t, w.exe, oldProgram)
	w.hasSeededPages(t)
	isGone(t, w.exe+".prev", w.pages+".prev")
	got := len(w.cf.deploys)
	if got != 1 {
		t.Errorf("the old Worker was deployed %d times", got)
	}
	wantLog := []string{"stop", "ping", "start v1.0.0"}
	if !slices.Equal(*w.log, wantLog) {
		t.Errorf("rolled back with %v, want %v", *w.log, wantLog)
	}
	status := w.status(t)
	if status.State != update.Failed || status.Step != stepWorker || status.Error != "boom" {
		t.Errorf("status: %+v", status)
	}
}

func TestRollbackStopsTheNewFusenBeforeItPutsTheOldDataBack(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{pages: seededPages})
	w.failFinish()
	w.server.onStop = func() {
		err := safefile.Write(filepath.Join(w.pages, "p_1", "page.json"), []byte(`{"format":99}`), safefile.PrivateFile)
		if err != nil {
			t.Error(err)
		}
	}
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	w.hasSeededPages(t)
}

func TestUpdateNamesTheFinishStepWhenTheNewProgramDiesQuietly(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.u.runFinish = func(context.Context, string) error { return errFinish }
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	status := w.status(t)
	if status.State != update.Failed || status.Step != stepFinish || status.Error != errFinish.Error() {
		t.Errorf("status: %+v", status)
	}
	hasContent(t, w.exe, oldProgram)
}

func TestUpdateTellsWhenTheRollbackFailsToo(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.failFinish()
	w.server.startFn = errNoStart
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	if !strings.Contains(w.out.String(), "Putting v1.0.0 back failed too, at \"start the old fusen\"") || !strings.Contains(w.out.String(), "fusen doctor") {
		t.Errorf("transcript:\n%s", w.out)
	}
	status := w.status(t)
	if status.Step != stepRollBack || !strings.Contains(status.Error, "boom") || !strings.Contains(status.Error, errNoStart.Error()) {
		t.Errorf("status: %+v", status)
	}
}

func TestUpdateRejectsADownloadThatPrintsAnotherVersion(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{pages: seededPages})
	w.u.versionOf = func(context.Context, string) (string, error) { return "fusen v9.9.9", nil }
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	hasContent(t, w.exe, oldProgram)
	isGone(t, w.exe+".prev", w.pages+".prev")
	status := w.status(t)
	if status.State != update.Failed || status.Step != stepCheck || !strings.Contains(status.Error, "fusen v9.9.9") {
		t.Errorf("status: %+v", status)
	}
	entries, err := os.ReadDir(filepath.Dir(w.exe))
	if err != nil || len(entries) != 1 {
		t.Errorf("left next to the program: %v, %v", entries, err)
	}
}

func TestUpdateRejectsADownloadThatWillNotRun(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.u.versionOf = func(context.Context, string) (string, error) { return "", errNoVersion }
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 || w.status(t).Step != stepCheck {
		t.Errorf("a download that won't run: %v", err)
	}
}

func TestFinishRunsTheStepsInOrder(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{version: newVersion, connected: true})
	err := w.u.finish(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"stop", "ping", "start v1.1.0", "health"}
	if !slices.Equal(*w.log, want) {
		t.Errorf("steps: %v, want %v", *w.log, want)
	}
	if len(w.cf.deploys) != 1 {
		t.Errorf("deploys: %d", len(w.cf.deploys))
	}
	conn, err := cloudflare.Load(w.u.a.cfg.CloudflareFile())
	if err != nil || conn.Name != "fusen" || conn.Secret != "s3cret" || conn.AccountID != "a1" {
		t.Errorf("the Worker's connection: %+v, %v", conn, err)
	}
	status := w.status(t)
	if status.State != update.Running || status.Step != stepVersion {
		t.Errorf("status: %+v", status)
	}
}

func TestFinishStopsWhenTheLocalDataIsFromANewerFusen(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{version: newVersion, pages: map[string]string{"p_1/page.json": `{"format":999}`}})
	err := w.u.finish(context.Background())
	if err == nil || w.status(t).Step != stepData || !slices.Equal(*w.log, []string{"stop"}) {
		t.Errorf("newer local data: %v, %+v, %v", err, w.status(t), *w.log)
	}
}

func TestFinishWithoutAWorkerSkipsIt(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{version: newVersion})
	err := w.u.finish(context.Background())
	if err != nil || len(w.cf.deploys) != 0 {
		t.Errorf("no Worker: %v, %d deploys", err, len(w.cf.deploys))
	}
}

func TestFinishNamesTheStepThatFailed(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name  string
		spoil func(*updateWorld)
		step  string
	}{
		{"the server won't start", func(w *updateWorld) { w.server.startFn = errNoStart }, stepStart},
		{"the server runs another version", func(w *updateWorld) { w.server.health = oldVersion }, stepVersion},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			w := newUpdateWorld(t, updateOptions{version: newVersion})
			test.spoil(w)
			err := w.u.finish(context.Background())
			if err == nil {
				t.Fatal("finished")
			}
			status := w.status(t)
			if status.State != update.Failed || status.Step != test.step || status.To != newVersion || status.Error == "" {
				t.Errorf("status: %+v", status)
			}
		})
	}
}

func TestDoctorSaysWhenUpdateChecksAreOff(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.u.a.cfg.CheckUpdates = false
	got := doctorLatest(context.Background(), w.u.a)
	if !got.ok || !strings.Contains(got.what, "FUSEN_NO_UPDATE_CHECK=1") {
		t.Errorf("checks off: %+v", got)
	}
	w.u.a.env.Version = "dev"
	got = doctorLatest(context.Background(), w.u.a)
	if !got.ok || !strings.Contains(got.what, "development build") {
		t.Errorf("a development build: %+v", got)
	}
}

func TestDoctorReportsAFailedUpdate(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.u.a.cfg.CheckUpdates = false
	failed := update.Status{To: newVersion, State: update.Failed, Step: stepWorker, Error: "boom", At: time.Now()}
	err := update.WriteStatus(w.u.a.cfg.UpdateStatusFile(), failed)
	if err != nil {
		t.Fatal(err)
	}
	checks := doctorUpdates(context.Background(), w.u.a)
	want := "the last update, to v1.1.0, failed at \"update the Worker\": boom"
	if len(checks) != 2 || checks[1].ok || checks[1].what != want || checks[1].advice != "" {
		t.Errorf("checks without an update log: %+v", checks)
	}
	err = os.WriteFile(w.u.a.cfg.UpdateLogFile(), []byte("deploying\n"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	checks = doctorUpdates(context.Background(), w.u.a)
	if len(checks) != 2 || checks[1].advice != "see "+w.u.a.cfg.UpdateLogFile() {
		t.Errorf("checks with an update log: %+v", checks)
	}
}

func TestUpdateOverwritesARunningStatusLeftByTheServer(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	started := update.Status{To: newVersion, State: update.Running, Step: "start", At: time.Now()}
	err := update.WriteStatus(w.u.a.cfg.UpdateStatusFile(), started)
	if err != nil {
		t.Fatal(err)
	}
	err = w.u.run(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	status := w.status(t)
	if status.State != update.Done || status.To != newVersion {
		t.Errorf("status: %+v", status)
	}
	hasContent(t, w.exe, newProgram)
}

var seededPages = map[string]string{
	"p_1/page.json":         `{"format":3,"page":{"id":"p_1"}}`,
	"p_1/versions/v-1.html": "<p>one</p>",
	"p_2/page.json":         `{"format":3,"page":{"id":"p_2"}}`,
}

func TestUpdateKeepsThePagesAsLinksAndDropsThemWhenItWorked(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{pages: seededPages})
	w.u.runFinish = func(context.Context, string) error {
		for name, content := range seededPages {
			hasContent(t, filepath.Join(w.pages+".prev", name), content)
			sameFile(t, filepath.Join(w.pages, name), filepath.Join(w.pages+".prev", name))
		}
		return nil
	}
	err := w.u.run(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	isGone(t, w.pages+".prev")
	w.hasSeededPages(t)
}

func (w *updateWorld) hasSeededPages(t *testing.T) {
	t.Helper()
	for name, content := range seededPages {
		hasContent(t, filepath.Join(w.pages, name), content)
	}
}

func sameFile(t *testing.T, a, b string) {
	t.Helper()
	first, err := os.Stat(a)
	if err != nil {
		t.Fatal(err)
	}
	second, err := os.Stat(b)
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(first, second) {
		t.Errorf("%s and %s are not the same file", a, b)
	}
}

func TestUpdateRollbackPutsTheKeptPagesBack(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{pages: seededPages})
	w.u.runFinish = func(context.Context, string) error {
		err := safefile.Write(filepath.Join(w.pages, "p_1", "page.json"), []byte(`{"format":4}`), safefile.PrivateFile)
		if err != nil {
			return err
		}
		err = os.RemoveAll(filepath.Join(w.pages, "p_2"))
		if err != nil {
			return err
		}
		err = os.MkdirAll(filepath.Join(w.pages, "p_3"), 0o700)
		if err != nil {
			return err
		}
		return errFinish
	}
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	w.hasSeededPages(t)
	isGone(t, w.pages+".prev", filepath.Join(w.pages, "p_3"))
}

func TestUpdateRollbackRemovesThePagesTheNewVersionMade(t *testing.T) {
	t.Parallel()
	w := newUpdateWorld(t, updateOptions{})
	w.u.runFinish = func(context.Context, string) error {
		err := os.MkdirAll(filepath.Join(w.pages, "p_1"), 0o700)
		if err != nil {
			return err
		}
		return errFinish
	}
	err := w.u.run(context.Background(), true)
	if exitCode(t, err) != 1 {
		t.Fatalf("exit: %v", err)
	}
	hasContent(t, w.exe, oldProgram)
	isGone(t, w.pages, w.pages+".prev", w.exe+".prev")
	if len(w.cf.deploys) != 0 {
		t.Error("deployed a Worker that isn't connected")
	}
}
