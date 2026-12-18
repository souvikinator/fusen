package cli

import (
	"context"
	"errors"
	"fmt"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/gist"
	"github.com/souvikinator/fusen/internal/login"
)

const defaultClient = "default"

var errNoLogin = errors.New("fusen can't log in when its input isn't a terminal")

func clientFlag(cmd *cobra.Command, clientID *string) {
	cmd.Flags().StringVar(clientID, "client-id", "",
		"log in through your own OAuth client from now on, or through fusen's again with "+defaultClient)
}

func (a *app) signIn(ctx context.Context, service login.Service, clientID string) (login.Tokens, error) {
	err := a.chooseClient(service, clientID)
	if err != nil {
		return nil, err
	}
	connected, err := a.logins.Connected(service)
	if err != nil {
		return nil, err
	}
	if connected {
		return a.logins.Tokens(service), nil
	}
	current, err := a.logins.ClientID(service)
	if err != nil {
		return nil, err
	}
	if !a.interactive() {
		return nil, fmt.Errorf("%w: run `fusen connect %s` in a terminal, or set %s", errNoLogin, service.Name, service.TokenEnv[0])
	}
	tok, err := service.Login(ctx, current, login.Prompt{Printf: a.printf, Open: func(address string) { a.openBrowser(ctx, address) }})
	if err != nil {
		return nil, err
	}
	err = a.logins.Store.Save(service, current, tok)
	if err != nil {
		return nil, err
	}
	return a.logins.Tokens(service), nil
}

func (a *app) chooseClient(service login.Service, clientID string) error {
	if clientID == "" {
		return nil
	}
	if clientID == defaultClient {
		clientID = ""
	}
	settings, err := a.cfg.LoadSettings()
	if err != nil {
		return err
	}
	if settings.Clients[service.Name] == clientID {
		return nil
	}
	err = a.cfg.SaveSettings(settings.WithClient(service.Name, clientID))
	if err != nil {
		return err
	}
	if clientID == "" {
		a.printf("%s logins go through fusen's own OAuth client again.\n", service.Label)
	} else {
		a.printf("%s logins go through the OAuth client %s from now on.\n", service.Label, clientID)
	}
	return nil
}

func (a *app) openBrowser(ctx context.Context, address string) {
	if a.env.Getenv("FUSEN_NO_BROWSER") == "" {
		startBrowser(ctx, address)
	}
}

func connectGistCmd(ctx context.Context, a *app) *cobra.Command {
	var clientID string
	cmd := &cobra.Command{
		Use:   "gist",
		Short: "Log in to GitHub, to publish pages as secret gists",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			tokens, err := a.signIn(ctx, login.GitHub, clientID)
			if err != nil {
				return err
			}
			account, err := gist.New(gist.API, tokens).Account(ctx)
			if err != nil {
				return err
			}
			a.printf("Connected to GitHub as @%s. Pages publish as secret gists from the Share menu.\n", account)
			return nil
		},
	}
	clientFlag(cmd, &clientID)
	return cmd
}

func disconnectGistCmd(a *app) *cobra.Command {
	return &cobra.Command{
		Use:   "gist",
		Short: "Forget the GitHub login",
		Args:  exactly(0),
		RunE: func(*cobra.Command, []string) error {
			err := a.logins.Store.Forget(login.GitHub)
			if err != nil {
				return err
			}
			a.printf("Forgot the GitHub login. Published gists stay up; revoke fusen's access at %s\n", githubApps)
			return nil
		},
	}
}

const githubApps = "https://github.com/settings/applications"
