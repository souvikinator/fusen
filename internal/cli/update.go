package cli

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/update"
)

var (
	errDevBuild      = errors.New("this is a development build, and updates only work on releases")
	errWrongVersion  = errors.New("the download reports another version than the release")
	errServerVersion = errors.New("fusen runs another version than the one just installed")
	errWorkerVersion = errors.New("the Worker runs another version")
)

const (
	stepDownload = "download"
	stepCheck    = "check the download"
	stepKeep     = "keep the old version"
	stepInstall  = "install"
	stepFinish   = "finish"
	stepRollBack = "roll back"

	stepStop    = "stop fusen"
	stepData    = "update the local data"
	stepWorker  = "update the Worker"
	stepStart   = "start fusen"
	stepVersion = "check the new version"
)

const (
	installDocs = "https://github.com/souvikinator/fusen#install"

	prevSuffix = ".prev"
	binaryMode = 0o755
)

type releases interface {
	Latest(ctx context.Context) (update.Release, error)
	Fetch(ctx context.Context, release update.Release, goos, goarch, dir string) (string, error)
}

type fusenServer interface {
	StopToUpdate(ctx context.Context) (pid int, err error)
	EnsureRunning(ctx context.Context, executable, version string) error
	Health(ctx context.Context) (client.Health, error)
}

type updater struct {
	a         *app
	ask       asker
	releases  releases
	server    fusenServer
	worker    *connector
	runFinish func(ctx context.Context, executable string) error
	versionOf func(ctx context.Context, executable string) (string, error)

	to       string
	exe      string
	fresh    string
	hadState bool
	hadPages bool
}

type task struct {
	name string
	run  func(ctx context.Context) error
}

type stepError struct {
	step string
	err  error
}

func (e *stepError) Error() string { return e.step + ": " + e.err.Error() }

func (e *stepError) Unwrap() error { return e.err }

func updateCmd(ctx context.Context, a *app) *cobra.Command {
	var yes, finish bool
	cmd := &cobra.Command{
		Use:   "update",
		Short: "Update fusen, its agent hooks and your Worker to the latest release",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			u := newUpdater(a)
			if finish {
				return u.finish(ctx)
			}
			return u.run(ctx, yes)
		},
	}
	set := cmd.Flags()
	set.BoolVar(&yes, "yes", false, "update without asking to confirm")
	set.BoolVar(&finish, "finish", false, "run the new version's steps, which `fusen update` starts by itself")
	set.Lookup("finish").Hidden = true
	return a.configured(cmd)
}

func newUpdater(a *app) *updater {
	return &updater{
		a:        a,
		ask:      newAsker(a.env),
		releases: update.NewSource(a.cfg.UpdateURL, a.env.Version, a.env.ReleaseKey),
		server:   a.client,
		worker:   newConnector(a, pingVersion(a.env.Version)),
		runFinish: func(ctx context.Context, executable string) error {
			cmd := exec.CommandContext(ctx, executable, "update", "--finish")
			cmd.Stdin, cmd.Stdout, cmd.Stderr = a.env.Stdin, a.env.Stdout, a.env.Stderr
			err := cmd.Run()
			if err != nil {
				return fmt.Errorf("run %s update --finish: %w", executable, err)
			}
			return nil
		},
		versionOf: func(ctx context.Context, executable string) (string, error) {
			output, err := exec.CommandContext(ctx, executable, "--version").Output()
			if err != nil {
				return "", fmt.Errorf("run %s --version: %w", executable, err)
			}
			return strings.TrimSpace(string(output)), nil
		},
	}
}

func pingVersion(version string) func(ctx context.Context, conn *cloudflare.Connection) error {
	return func(ctx context.Context, conn *cloudflare.Connection) error {
		info, err := cloudflare.NewClient(conn).Info(ctx)
		if err != nil {
			return fmt.Errorf("ask the Worker: %w", err)
		}
		if info.Version != version {
			return fmt.Errorf("%w: it runs %s, not %s", errWorkerVersion, info.Version, version)
		}
		return nil
	}
}

func (u *updater) run(ctx context.Context, yes bool) error {
	if !update.IsRelease(u.a.env.Version) {
		return fmt.Errorf("fusen %s: %w", u.a.env.Version, errDevBuild)
	}
	exe, err := filepath.EvalSymlinks(u.a.env.Executable)
	if err != nil {
		return fmt.Errorf("find the fusen program: %w", err)
	}
	var release update.Release
	err = u.a.spin(ctx, "Looking for the latest release…", func(ctx context.Context) error {
		var lookupErr error
		release, lookupErr = u.releases.Latest(ctx)
		return lookupErr
	})
	if err != nil {
		return fmt.Errorf("look for the latest release: %w", err)
	}
	if !update.IsNewer(release.Version, u.a.env.Version) {
		u.a.printf("fusen %s is the latest.\n", u.a.env.Version)
		return nil
	}
	u.to, u.exe = release.Version, exe
	dir, err := os.MkdirTemp(filepath.Dir(exe), ".fusen-update-*")
	if err != nil {
		return u.giveUp(&stepError{stepDownload, fmt.Errorf("fusen can't replace itself in %s, so reinstall it into a folder you own with the install script (%s): %w",
			filepath.Dir(exe), installDocs, err)})
	}
	defer func() { _ = os.RemoveAll(dir) }()
	confirmed, err := u.confirm(ctx, exe, release.Version, yes)
	if err != nil {
		return err
	}
	if !confirmed {
		u.a.printf("Cancelled. Nothing was changed.\n")
		return nil
	}
	return u.lead(ctx, release, dir)
}

func (u *updater) confirm(ctx context.Context, exe, to string, yes bool) (bool, error) {
	u.a.printf("fusen %s -> %s will:\n  replace the program at %s\n", u.a.env.Version, to, exe)
	u.a.printf("  bring the agent hooks that fusen set up to date\n")
	conn, err := cloudflare.Load(u.a.cfg.CloudflareFile())
	switch {
	case err == nil:
		u.a.printf("  redeploy the Worker %q in %s\n", conn.Name, conn.Account())
	case !errors.Is(err, cloudflare.ErrNotConnected):
		return false, err
	}
	u.a.printf("  restart fusen (open pages will offer a reload)\n")
	if yes {
		return true, nil
	}
	if !u.a.interactive() {
		return false, fmt.Errorf("%w: say --yes to update without asking", errNotAsking)
	}
	return u.ask.confirm(ctx, "Update fusen to "+to+"?")
}

func (u *updater) lead(ctx context.Context, release update.Release, dir string) error {
	tasks := []task{
		{stepDownload, func(ctx context.Context) error { return u.download(ctx, release, dir) }},
		{stepCheck, u.checkDownload},
		{stepKeep, u.keepOld},
		{stepInstall, u.install},
		{stepFinish, func(ctx context.Context) error { return u.runFinish(ctx, u.exe) }},
	}
	failed := u.runTasks(ctx, tasks, true)
	switch {
	case failed == nil:
		u.succeed()
		return nil
	case failed.step == stepFinish:
		return u.rollBack(ctx, failed)
	default:
		u.removeKept()
		return u.giveUp(failed)
	}
}

func (u *updater) download(ctx context.Context, release update.Release, dir string) error {
	var err error
	u.fresh, err = u.releases.Fetch(ctx, release, runtime.GOOS, runtime.GOARCH, dir)
	if err != nil {
		return fmt.Errorf("fetch %s: %w", release.Version, err)
	}
	return nil
}

func (u *updater) checkDownload(ctx context.Context) error {
	printed, err := u.versionOf(ctx, u.fresh)
	if err != nil {
		return err
	}
	want := "fusen " + u.to
	if printed != want {
		return fmt.Errorf("%w: it printed %q, not %q", errWrongVersion, printed, want)
	}
	return nil
}

func (u *updater) keepOld(context.Context) error {
	_, err := keep(u.exe, binaryMode)
	if err != nil {
		return err
	}
	u.hadState, err = keep(store.LegacyStateFile(u.a.cfg.Home), safefile.PrivateFile)
	if err != nil {
		return err
	}
	u.hadPages, err = u.keepPages()
	return err
}

// keepPages links every file of the pages folder into pages.prev, a copy that costs no space. It is a
// true snapshot because a page.json is only ever replaced by a rename and a version file is never edited.
func (u *updater) keepPages() (bool, error) {
	pages := store.PagesDir(u.a.cfg.Home)
	kept := pages + prevSuffix
	err := os.RemoveAll(kept)
	if err != nil {
		return false, fmt.Errorf("remove the old %s: %w", kept, err)
	}
	_, err = os.Stat(pages)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("keep %s: %w", pages, err)
	}
	err = linkTree(u.a.cfg.Home, filepath.Base(pages), filepath.Base(kept))
	if err != nil {
		return false, fmt.Errorf("keep %s as %s: %w", pages, kept, err)
	}
	return true, nil
}

// linkTree makes the folder to as a tree of hard links to the files of the folder from; both are names inside home.
func linkTree(home, from, to string) error {
	root, err := os.OpenRoot(home)
	if err != nil {
		return fmt.Errorf("open %s: %w", home, err)
	}
	err = fs.WalkDir(root.FS(), from, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, relErr := filepath.Rel(from, path)
		if relErr != nil {
			return fmt.Errorf("find %s in %s: %w", path, from, relErr)
		}
		target := filepath.Join(to, rel)
		if entry.IsDir() {
			return root.Mkdir(target, safefile.PrivateDir)
		}
		return root.Link(path, target)
	})
	return errors.Join(err, root.Close())
}

func (u *updater) install(context.Context) error {
	err := os.Rename(u.fresh, u.exe)
	if err != nil {
		return fmt.Errorf("replace %s: %w", u.exe, err)
	}
	return nil
}

func keep(file string, mode fs.FileMode) (bool, error) {
	data, exists, err := safefile.Read(file)
	if err != nil || !exists {
		return false, err
	}
	return true, safefile.Write(file+prevSuffix, data, mode)
}

func (u *updater) removeKept() {
	for _, file := range []string{u.exe + prevSuffix, store.LegacyStateFile(u.a.cfg.Home) + prevSuffix} {
		err := os.Remove(file)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			u.a.printf("Couldn't remove %s: %v\n", file, err)
		}
	}
	kept := store.PagesDir(u.a.cfg.Home) + prevSuffix
	err := os.RemoveAll(kept)
	if err != nil {
		u.a.printf("Couldn't remove %s: %v\n", kept, err)
	}
}

func (u *updater) succeed() {
	u.removeKept()
	u.record(update.Done, "", "")
	u.a.printf("fusen is now %s.\n", u.to)
}

func (u *updater) giveUp(failed *stepError) error {
	u.record(update.Failed, failed.step, failed.err.Error())
	u.a.printf("Update to %s failed at %q: %v. fusen %s is as it was.\n", u.to, failed.step, failed.err, u.a.env.Version)
	return &exitError{code: 1}
}

func (u *updater) rollBack(ctx context.Context, failed *stepError) error {
	step, message := u.finishFailure(failed)
	tasks := []task{
		{"put back the old program", u.restoreProgram},
		{stepStop, u.stopServer},
		{"put back the old local data", u.restoreState},
		{"redeploy the old Worker", u.deployWorker},
		{"start the old fusen", u.startServer},
	}
	broken := u.runTasks(ctx, tasks, false)
	if broken == nil {
		u.a.printf("Update to %s failed at %q: %s. fusen %s is back as it was.\n", u.to, step, message, u.a.env.Version)
	} else {
		u.record(update.Failed, stepRollBack, fmt.Sprintf("%s: %s; rolling back failed: %v", step, message, broken))
		u.a.printf("Update to %s failed at %q: %s. Putting %s back failed too, at %q: %v. Run `fusen doctor` to see where fusen stands.\n",
			u.to, step, message, u.a.env.Version, broken.step, broken.err)
	}
	return &exitError{code: 1}
}

func (u *updater) finishFailure(failed *stepError) (step, message string) {
	status, ok, err := update.ReadStatus(u.a.cfg.UpdateStatusFile())
	if err != nil {
		u.a.printf("Couldn't read the update status: %v\n", err)
	}
	if ok && status.State == update.Failed && status.To == u.to {
		return status.Step, status.Error
	}
	u.record(update.Failed, failed.step, failed.err.Error())
	return failed.step, failed.err.Error()
}

func (u *updater) restoreProgram(context.Context) error {
	err := os.Rename(u.exe+prevSuffix, u.exe)
	if err != nil {
		return fmt.Errorf("restore %s: %w", u.exe, err)
	}
	return nil
}

func (u *updater) restoreState(context.Context) error {
	err := u.restoreLegacyState()
	if err != nil {
		return err
	}
	return u.restorePages()
}

func (u *updater) restoreLegacyState() error {
	file := store.LegacyStateFile(u.a.cfg.Home)
	if u.hadState {
		err := os.Rename(file+prevSuffix, file)
		if err != nil {
			return fmt.Errorf("restore %s: %w", file, err)
		}
		return nil
	}
	err := os.Remove(file)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove %s: %w", file, err)
	}
	return nil
}

func (u *updater) restorePages() error {
	pages := store.PagesDir(u.a.cfg.Home)
	err := os.RemoveAll(pages)
	if err != nil {
		return fmt.Errorf("remove %s: %w", pages, err)
	}
	if !u.hadPages {
		return nil
	}
	err = os.Rename(pages+prevSuffix, pages)
	if err != nil {
		return fmt.Errorf("restore %s: %w", pages, err)
	}
	return nil
}

func (u *updater) finish(ctx context.Context) error {
	exe, err := filepath.EvalSymlinks(u.a.env.Executable)
	if err != nil {
		return fmt.Errorf("find the fusen program: %w", err)
	}
	u.to, u.exe = u.a.env.Version, exe
	tasks := []task{
		{stepStop, u.stopServer},
		{stepData, u.migrateState},
		{stepWorker, u.deployWorker},
		{stepStart, u.startServer},
		{stepVersion, u.checkServer},
	}
	failed := u.runTasks(ctx, tasks, true)
	if failed == nil {
		return nil
	}
	leaderWillReport := u.record(update.Failed, failed.step, failed.err.Error())
	if !leaderWillReport {
		return failed
	}
	return &exitError{code: 1}
}

func (u *updater) stopServer(ctx context.Context) error {
	_, err := u.server.StopToUpdate(ctx)
	if err != nil && !errors.Is(err, client.ErrUnreachable) {
		return fmt.Errorf("ask the running fusen to stop: %w", err)
	}
	return nil
}

func (u *updater) migrateState(context.Context) error {
	_, err := store.Open(u.a.cfg.Home, nil)
	if err != nil {
		return fmt.Errorf("open the local data: %w", err)
	}
	return nil
}

func (u *updater) deployWorker(ctx context.Context) error {
	conn, err := cloudflare.Load(u.a.cfg.CloudflareFile())
	if errors.Is(err, cloudflare.ErrNotConnected) {
		return nil
	}
	if err != nil {
		return err
	}
	err = u.worker.deployWorker(ctx, &conn)
	if err != nil {
		return err
	}
	return u.worker.waitForWorker(ctx, &conn)
}

func (u *updater) startServer(ctx context.Context) error {
	err := u.server.EnsureRunning(ctx, u.exe, u.a.env.Version)
	if err != nil {
		return fmt.Errorf("run %s serve: %w", u.exe, err)
	}
	return nil
}

func (u *updater) checkServer(ctx context.Context) error {
	health, err := u.server.Health(ctx)
	if err != nil {
		return fmt.Errorf("ask fusen its version: %w", err)
	}
	if health.Version != u.a.env.Version {
		return fmt.Errorf("%w: it runs %s, not %s", errServerVersion, health.Version, u.a.env.Version)
	}
	return nil
}

func (u *updater) runTasks(ctx context.Context, tasks []task, report bool) *stepError {
	for _, t := range tasks {
		if report {
			u.record(update.Running, t.name, "")
		}
		err := t.run(ctx)
		if err != nil {
			return &stepError{step: t.name, err: err}
		}
	}
	return nil
}

func (u *updater) record(state update.State, step, message string) bool {
	status := update.Status{To: u.to, State: state, Step: step, Error: message, At: time.Now()}
	err := update.WriteStatus(u.a.cfg.UpdateStatusFile(), status)
	if err != nil {
		u.a.printf("Couldn't save the update status: %v\n", err)
		return false
	}
	return true
}
