package agents

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/agents/codexapp/codexapptest"
)

func TestMain(m *testing.M) {
	code, ran := codexapptest.RunAsCodex(os.Args)
	if !ran {
		code = m.Run()
	}
	os.Exit(code)
}

func codexAppEnv(originator string) *InstallContext {
	return &InstallContext{Getenv: func(name string) string {
		if name == "CODEX_INTERNAL_ORIGINATOR_OVERRIDE" {
			return originator
		}
		return ""
	}}
}

func TestOnlyTheCodexAppsSessionsTakeCommentsThroughAQueue(t *testing.T) {
	t.Parallel()
	for _, originator := range []string{"", "codex_cli_rs", "codex-tui", "codex_vscode"} {
		if codex.Queue(codexAppEnv(originator), 42) != nil {
			t.Errorf("a session started by %q has a queue", originator)
		}
	}
	if codex.Queue(codexAppEnv("Codex Desktop"), 42) == nil {
		t.Error("the Codex app's session has no queue")
	}
	for _, driver := range Drivers {
		if driver.Name != "codex" && driver.Queue(codexAppEnv("Codex Desktop"), 42) != nil {
			t.Errorf("%s has a queue", driver.Name)
		}
	}
}

func TestTheQueueIsWrittenThroughTheAppServersOwnProgram(t *testing.T) {
	t.Parallel()
	app := codexapptest.StartApp(t)
	queue := codex.Queue(codexAppEnv("Codex Desktop"), app.PID)

	err := queue.Add(context.Background(), thread, "-v means verbose = yes")
	if err != nil {
		t.Fatal(err)
	}

	got := app.Queued(t)
	if len(got) != 1 || got[0] != (codexapptest.Queued{Thread: thread, Text: "-v means verbose = yes"}) {
		t.Errorf("queued %+v", got)
	}
}

func TestAQueueThatFailsSaysWhatCodexSaid(t *testing.T) {
	t.Parallel()
	app := codexapptest.StartApp(t)
	queue := codex.Queue(codexAppEnv("Codex Desktop"), app.PID)
	app.BreakQueue(t)

	err := queue.Add(context.Background(), thread, "hello")

	if err == nil || !strings.Contains(err.Error(), "the queue is broken") {
		t.Errorf("err = %v", err)
	}
	app.Quit(t)
	err = queue.Add(context.Background(), thread, "hello")
	if err == nil {
		t.Error("an app that quit took a message")
	}
}

func TestTheQueueRunsNoProgramButCodex(t *testing.T) {
	t.Parallel()
	queue := codex.Queue(codexAppEnv("Codex Desktop"), os.Getpid()) // the test binary, not a program called codex

	err := queue.Add(context.Background(), thread, "hello")

	if !errors.Is(err, errNotCodex) {
		t.Errorf("err = %v, want %v", err, errNotCodex)
	}
}
