// Command fusen puts a comment layer on agent-made HTML and sends comments back to the agent.
package main

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime/debug"

	"github.com/souvikinator/fusen/internal/cli"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/proc"
)

var (
	version          = ""
	site             = ""
	cloudflareClient = ""
	githubClient     = ""
	releaseKey       = ""
)

func main() {
	cwd, err := os.Getwd()
	if err != nil {
		cwd = "."
	}
	executable, err := os.Executable()
	if err != nil {
		executable = os.Args[0]
	}
	// An unknown home is reported by config.FromEnv when something needs it.
	home, _ := os.UserHomeDir()
	env := cli.Env{
		Stdin:            os.Stdin,
		StdinIsTerminal:  isTerminal(os.Stdin),
		Stdout:           os.Stdout,
		StdoutIsTerminal: isTerminal(os.Stdout),
		Stderr:           os.Stderr,
		StderrIsTerminal: isTerminal(os.Stderr),
		Getenv:           os.Getenv,
		Cwd:              cwd,
		Parent:           os.Getppid(),
		Home:             home,
		Executable:       executable,
		Version:          currentVersion(),
		Detach:           detach(executable),
		RunSelf:          runSelf(executable),
		Site:             site,
		Clients:          map[string]string{login.Cloudflare.Name: cloudflareClient, login.GitHub.Name: githubClient},
		ReleaseKey:       releaseKey,
	}
	os.Exit(cli.Run(context.Background(), os.Args[1:], env))
}

func detach(executable string) func(dir, logFile string, args ...string) error {
	return func(dir, logFile string, args ...string) error {
		cmd := exec.CommandContext(context.Background(), executable, args...)
		cmd.Dir = dir
		err := proc.Start(cmd, logFile)
		if err != nil {
			return fmt.Errorf("start fusen %v: %w", args, err)
		}
		err = cmd.Process.Release()
		if err != nil {
			return fmt.Errorf("start fusen %v: %w", args, err)
		}
		return nil
	}
}

func runSelf(executable string) func(ctx context.Context, args ...string) error {
	return func(ctx context.Context, args ...string) error {
		output, err := exec.CommandContext(ctx, executable, args...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("run fusen %v: %w: %s", args, err, bytes.TrimSpace(output))
		}
		return nil
	}
}

func isTerminal(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func currentVersion() string {
	if version != "" {
		return version
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "dev"
	}
	revision, modified := "", false
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision":
			revision = setting.Value
		case "vcs.modified":
			modified = setting.Value == "true"
		}
	}
	if revision == "" {
		return "dev"
	}
	if len(revision) > 12 {
		revision = revision[:12]
	}
	if modified {
		revision += "-dirty"
	}
	return "dev-" + revision
}
