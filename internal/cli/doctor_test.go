package cli

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/server"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
)

func TestDoctorIsFineWithGistsThatWereNeverSetUp(t *testing.T) {
	t.Parallel()
	for _, err := range []error{
		fmt.Errorf("%w to GitHub: run `fusen connect gist`", login.ErrNotConnected),
		fmt.Errorf("%w for GitHub in this build", login.ErrNoClient),
	} {
		got := gistCheck("", err)
		if !got.ok || !strings.Contains(got.what, err.Error()) {
			t.Errorf("%v: %+v", err, got)
		}
	}
	got := gistCheck("octocat", nil)
	if !got.ok || got.what != "gist publishing: ready, as @octocat" {
		t.Errorf("working: %+v", got)
	}
}

func TestDoctorFlagsAGistLoginThatStoppedWorking(t *testing.T) {
	t.Parallel()
	for _, err := range []error{
		fmt.Errorf("%w: GitHub didn't renew it (bad_refresh_token); run `fusen connect gist` to log in again", login.ErrExpired),
		errors.New("GitHub didn't answer"),
	} {
		got := gistCheck("", err)
		if got.ok || !strings.Contains(got.what, err.Error()) {
			t.Errorf("%v: %+v", err, got)
		}
	}
}

func page(title, session string, state sessions.State, waiting int) server.PageSummary {
	return server.PageSummary{
		Title: title, Session: store.Optional(session), Waiting: waiting, Agent: server.PageAgent{State: state},
	}
}

func TestDoctorNamesOnlyThePagesWhereQuestionsWait(t *testing.T) {
	t.Parallel()
	got := waitingChecks([]server.PageSummary{
		page("finished long ago", "s1", sessions.Offline, 0),
		page("old agent, nothing asked", "", sessions.Offline, 0),
		page("listening", "s2", sessions.Listening, 2),
		page("asked while away", "s3", sessions.Offline, 1),
		page("asked an old agent", "", sessions.Offline, 3),
	})
	if len(got) != 2 {
		t.Fatalf("checks = %+v", got)
	}
	if got[0].ok || got[0].what != `"asked while away": 1 question waits for its agent session, which isn't listening` ||
		!strings.Contains(got[0].advice, "type something to it") {
		t.Errorf("offline: %+v", got[0])
	}
	if got[1].ok || got[1].what != `"asked an old agent": 3 questions wait, but no agent session opened the page` ||
		!strings.Contains(got[1].advice, "open it again from your agent's session") {
		t.Errorf("no session: %+v", got[1])
	}
}
