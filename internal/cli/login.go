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

var (
	errNoLogin         = errors.New("fusen can't log in when its input isn't a terminal")
	errClientWithToken = errors.New("--client-id is for logging in")
)

func clientFlag(cmd *cobra.Command, clientID *string) {
	cmd.Flags().StringVar(clientID, "client-id", "",
		"log in through your own OAuth client from now on, or through fusen's again with "+defaultClient)
}

// signIn runs use with a login to the service, through chosen: a client ID from --client-id, defaultClient for
// fusen's own, or "" for the one in use. fusen logs in first when it has no login from that client, and again when
// use finds the service no longer takes the saved one. A newly chosen client is kept once fusen has a login from it.
// A token from the environment stands in for any login, so there is no client to choose then.
func (a *app) signIn(ctx context.Context, service login.Service, chosen string, use func(context.Context) error) error {
	variable := a.logins.TokenVariable(service)
	if variable != "" && chosen != "" {
		return fmt.Errorf("%w, but %s is set: unset it to log in through another client", errClientWithToken, variable)
	}
	if variable != "" {
		return use(ctx)
	}
	clientID, err := a.clientToUse(service, chosen)
	if err != nil {
		return err
	}
	saved, err := a.logins.Store.Has(service, clientID)
	if err != nil {
		return err
	}
	if saved {
		err = a.chooseClient(service, chosen)
		if err != nil {
			return err
		}
		err = use(ctx)
		if !errors.Is(err, login.ErrExpired) {
			return err
		}
		a.printf("The saved %s login no longer works, so fusen logs in again.\n", service.Label)
	}
	err = a.logIn(ctx, service, clientID)
	if err != nil {
		return err
	}
	err = a.chooseClient(service, chosen)
	if err != nil {
		return err
	}
	return use(ctx)
}

func (a *app) clientToUse(service login.Service, chosen string) (string, error) {
	switch chosen {
	case "":
		return a.logins.ClientID(service)
	case defaultClient:
		return a.logins.BuiltinClientID(service)
	default:
		return chosen, nil
	}
}

func (a *app) logIn(ctx context.Context, service login.Service, clientID string) error {
	if !a.interactive() {
		return fmt.Errorf("%w: run `fusen connect %s` in a terminal, or set %s", errNoLogin, service.Name, service.TokenEnv[0])
	}
	tok, err := service.Login(ctx, clientID, login.Prompt{Printf: a.printf, Open: func(address string) { a.openBrowser(ctx, address) }})
	if err != nil {
		return err
	}
	return a.logins.Store.Save(service, clientID, tok)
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
			return a.signIn(ctx, login.GitHub, clientID, func(ctx context.Context) error {
				account, err := gist.New(gist.API, a.logins.Tokens(login.GitHub)).Account(ctx)
				if err != nil {
					return err
				}
				a.printf("Connected to GitHub as @%s. Pages publish as secret gists from the Share menu.\n", account)
				return nil
			})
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
