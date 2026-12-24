package cli

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"time"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/gist"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/server"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/update"
)

const doctorTimeout = 5 * time.Second

type check struct {
	ok     bool
	what   string
	advice string
}

func doctorCmd(ctx context.Context, a *app) *cobra.Command {
	return a.configured(&cobra.Command{
		Use:   "doctor",
		Short: "Check fusen, its ports, agents' hooks, GitHub, wifi and Cloudflare",
		Args:  exactly(0),
		RunE:  func(_ *cobra.Command, _ []string) error { return runDoctor(ctx, a) },
	})
}

func runDoctor(ctx context.Context, a *app) error {
	checks := []check{{true, fmt.Sprintf("%s %s at %s", a.paint.look("fusen"), a.env.Version, a.env.Executable), ""}}
	err := a.spin(ctx, "Checking…", func(ctx context.Context) error {
		checks = append(checks, doctorServer(ctx, a)...)
		checks = append(checks, doctorAgents(ctx, a)...)
		checks = append(checks, doctorSharing(ctx, a)...)
		checks = append(checks, doctorCloudflare(ctx, a))
		checks = append(checks, doctorUpdates(ctx, a)...)
		return nil
	})
	if err != nil {
		return err
	}

	problems := 0
	for _, c := range checks {
		mark := a.paint.fine("ok") + " "
		if !c.ok {
			mark = a.paint.look("!!") + " "
			problems++
		}
		a.printf("%s %s\n", mark, c.what)
		if c.advice != "" {
			a.printf("     %s\n", c.advice)
		}
	}
	if problems == 0 {
		a.printf("\nAll good.\n")
	} else {
		a.printf("\n%s\n", a.paint.look(fmt.Sprintf("%d thing(s) to look at.", problems)))
	}
	return nil
}

func doctorServer(ctx context.Context, a *app) []check {
	health, err := a.client.Health(ctx)
	if err != nil {
		return []check{{true, "fusen isn't running (it starts with the first `fusen open`)", ""}}
	}
	sameVersion := health.Version == a.env.Version
	contentUp := reachable(ctx, a.cfg.ContentBase()+"/favicon.svg")
	out := []check{
		{
			sameVersion, fmt.Sprintf("running: version %s, pid %d, %s", health.Version, health.PID, a.cfg.OwnerBase()),
			ifNot(sameVersion, "another version than this binary; the next `fusen open` restarts it"),
		},
		{
			contentUp, "pages are served from " + a.cfg.ContentBase(),
			ifNot(contentUp, "the content port doesn't answer; is FUSEN_CONTENT_PORT taken by another program?"),
		},
		keyCheck(a.cfg),
	}
	var overview struct {
		Pages []doctorPage `json:"pages"`
	}
	err = a.client.Do(ctx, http.MethodGet, "/api/overview", nil, &overview)
	if err != nil {
		return append(out, check{false, "couldn't list pages: " + err.Error(), ""})
	}
	return append(out, waitingChecks(overview.Pages)...)
}

type doctorPage struct {
	Title string `json:"title"`
	Agent struct {
		State sessions.State `json:"state"`
	} `json:"agent"`
	Session string `json:"session"`
	Waiting int    `json:"waiting"`
}

// waitingChecks are the pages with questions that no agent gets yet. A page with nothing waiting is fine, whatever
// became of the session that opened it.
func waitingChecks(pages []doctorPage) []check {
	var out []check
	for _, page := range pages {
		if page.Waiting == 0 {
			continue
		}
		switch {
		case page.Session == "":
			out = append(out, check{
				false, fmt.Sprintf("%q: %s, but no agent session opened the page", page.Title, questionsWait(page.Waiting)),
				"open it again from your agent's session (an agent too old to say its session can't own a page)",
			})
		case page.Agent.State == sessions.Offline:
			out = append(out, check{
				false, fmt.Sprintf("%q: %s for its agent session, which isn't listening", page.Title, questionsWait(page.Waiting)),
				"they go with its next turn: type something to it; if the session is closed, open the page from a new one",
			})
		}
	}
	return out
}

func questionsWait(n int) string {
	if n == 1 {
		return "1 question waits"
	}
	return fmt.Sprintf("%d questions wait", n)
}

func keyCheck(cfg config.Config) check {
	info, err := os.Stat(cfg.KeyFile())
	switch {
	case err != nil:
		return check{false, "no owner key at " + cfg.KeyFile(), "it is made when fusen starts; run `fusen open` on a page"}
	case info.Mode().Perm()&0o077 != 0:
		return check{
			false, fmt.Sprintf("owner key %s is readable by others (%v)", cfg.KeyFile(), info.Mode().Perm()),
			"run: chmod 600 " + cfg.KeyFile(),
		}
	default:
		return check{true, "owner key is private", ""}
	}
}

func reachable(ctx context.Context, url string) bool {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, http.NoBody)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func doctorAgents(ctx context.Context, a *app) []check {
	out := make([]check, 0, len(agents.Drivers))
	for _, driver := range agents.Drivers {
		changes, err := a.installChanges(driver, true)
		switch {
		case err != nil:
			out = append(out, check{false, driver.Label + ": " + err.Error(), ""})
		case changes.Changed == 0:
			out = append(out, check{true, driver.Label + ": installed", ""})
		case !changes.Found:
			out = append(out, check{true, driver.Label + ": not installed", "if you use it: fusen install " + driver.Name})
		default:
			out = append(out, check{
				false, driver.Label + ": installed, but out of date or for another fusen binary",
				"run: fusen install " + driver.Name + " (then restart its sessions)",
			})
		}
		if err == nil && changes.Found {
			out = append(out, doctorHealth(ctx, a, driver)...)
		}
	}
	return out
}

func doctorHealth(ctx context.Context, a *app, driver agents.Driver) []check {
	in, err := a.installContext(true)
	if err != nil {
		return []check{{false, driver.Label + ": " + err.Error(), ""}}
	}
	ctx, cancel := context.WithTimeout(ctx, doctorTimeout)
	defer cancel()
	health := driver.Health(ctx, in)
	out := make([]check, 0, len(health))
	for _, each := range health {
		out = append(out, check{each.OK, driver.Label + ": " + each.What, each.Advice})
	}
	return out
}

func doctorSharing(ctx context.Context, a *app) []check {
	var out []check
	ip, err := server.LANAddress()
	if err != nil {
		out = append(out, check{true, "wifi sharing: " + err.Error(), ""})
	} else {
		out = append(out, check{true, "wifi sharing: people on this network open links at " + ip.String(), ""})
	}
	ctx, cancel := context.WithTimeout(ctx, doctorTimeout)
	defer cancel()
	account, err := gist.New(gist.API, a.logins.Tokens(login.GitHub)).Account(ctx)
	return append(out, gistCheck(account, err))
}

// gistCheck is fine when gists work or were never set up, since they are optional, and a problem when a login that
// was set up stopped working.
func gistCheck(account string, err error) check {
	switch {
	case errors.Is(err, login.ErrNotConnected) || errors.Is(err, login.ErrNoClient):
		return check{true, "gist publishing: " + err.Error(), ""}
	case err != nil:
		return check{false, "gist publishing: " + err.Error(), ""}
	default:
		return check{true, "gist publishing: ready, as @" + account, ""}
	}
}

func doctorCloudflare(ctx context.Context, a *app) check {
	conn, err := cloudflare.Load(a.cfg.CloudflareFile())
	if errors.Is(err, cloudflare.ErrNotConnected) {
		return check{true, "cloudflare publishing: not set up (fusen connect cloudflare)", ""}
	}
	if err != nil {
		return check{false, "cloudflare publishing: " + err.Error(), ""}
	}
	ctx, cancel := context.WithTimeout(ctx, doctorTimeout)
	defer cancel()
	info, err := cloudflare.NewClient(&conn).Info(ctx)
	switch {
	case err != nil:
		return check{false, "cloudflare publishing: " + err.Error(), "run `fusen connect cloudflare` again"}
	case info.Version != a.env.Version:
		return check{
			false, fmt.Sprintf("cloudflare publishing: %s runs fusen %s, this is %s", conn.Host(), info.Version, a.env.Version),
			"run `fusen connect cloudflare` to update it",
		}
	default:
		return check{true, "cloudflare publishing: ready, at " + conn.URL + " in " + conn.Account(), ""}
	}
}

func doctorUpdates(ctx context.Context, a *app) []check {
	out := []check{doctorLatest(ctx, a)}
	status, ok, err := update.ReadStatus(a.cfg.UpdateStatusFile())
	switch {
	case err != nil:
		out = append(out, check{false, "update status: " + err.Error(), ""})
	case ok && status.State == update.Failed:
		out = append(out, check{false, fmt.Sprintf("the last update, to %s, failed at %q: %s", status.To, status.Step, status.Error), updateLogAdvice(a)})
	}
	return out
}

func updateLogAdvice(a *app) string {
	file := a.cfg.UpdateLogFile()
	_, err := os.Stat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return ""
	}
	return "see " + file
}

func doctorLatest(ctx context.Context, a *app) check {
	switch {
	case !update.IsRelease(a.env.Version):
		return check{true, "updates: a development build has none", ""}
	case !a.cfg.CheckUpdates:
		return check{true, "updates: checks are off (FUSEN_NO_UPDATE_CHECK=1), so fusen does not ask", ""}
	}
	ctx, cancel := context.WithTimeout(ctx, doctorTimeout)
	defer cancel()
	latest, err := update.Cache{File: a.cfg.UpdateFile()}.Latest(ctx, update.NewSource(a.cfg.UpdateURL, a.env.Version, a.env.ReleaseKey), time.Now())
	switch {
	case err != nil:
		return check{true, "updates: couldn't look for a new release: " + err.Error(), ""}
	case update.IsNewer(latest, a.env.Version):
		return check{true, fmt.Sprintf("updates: fusen %s is out: run `fusen update`", latest), ""}
	default:
		return check{true, "updates: fusen is up to date", ""}
	}
}

func ifNot(ok bool, advice string) string {
	if ok {
		return ""
	}
	return advice
}
