package cli

import (
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/web"
)

var errViewerURL = errors.New("the viewer must be an https:// address")

const viewerDirMode = 0o750

func viewerCmd(a *app) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "viewer",
		Short: "Where gist links open; export the viewer for GitHub Pages",
		Args:  exactly(0),
		RunE:  func(*cobra.Command, []string) error { return showViewer(a) },
	}
	cmd.AddCommand(
		&cobra.Command{
			Use:   "set <https-url>",
			Short: "Open gist links in this viewer",
			Args:  exactly(1),
			RunE: func(_ *cobra.Command, args []string) error {
				err := checkViewerURL(args[0])
				if err != nil {
					return err
				}
				return saveViewer(a, args[0])
			},
		},
		&cobra.Command{
			Use:   "reset",
			Short: "Go back to the default viewer",
			Args:  exactly(0),
			RunE:  func(*cobra.Command, []string) error { return saveViewer(a, "") },
		},
		&cobra.Command{
			Use:   "export <folder>",
			Short: "Write the viewer's files, to host on GitHub Pages",
			Args:  exactly(1),
			RunE:  func(_ *cobra.Command, args []string) error { return exportViewer(a, args[0]) },
		},
	)
	return a.configured(cmd)
}

func showViewer(a *app) error {
	settings, err := a.cfg.LoadSettings()
	if err != nil {
		return err
	}
	a.printf("Gist links open in %s\n", settings.Viewer())
	return nil
}

func saveViewer(a *app, viewer string) error {
	settings, err := a.cfg.LoadSettings()
	if err != nil {
		return err
	}
	settings.GistViewer = viewer
	err = a.cfg.SaveSettings(settings)
	if err != nil {
		return err
	}
	a.printf("Gist links now open in %s (links already shared keep their old address)\n", settings.Viewer())
	return nil
}

func checkViewerURL(text string) error {
	parsed, err := url.Parse(text)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return fmt.Errorf("%w with no query or fragment, like https://you.github.io/viewer/", errViewerURL)
	}
	return nil
}

func exportViewer(a *app, folder string) error {
	if !filepath.IsAbs(folder) {
		folder = filepath.Join(a.env.Cwd, folder)
	}
	err := os.MkdirAll(folder, viewerDirMode)
	if err != nil {
		return fmt.Errorf("create %s: %w", folder, err)
	}
	files, err := fs.Sub(web.Viewer, "viewer")
	if err != nil {
		return fmt.Errorf("viewer files: %w", err)
	}
	entries, err := fs.ReadDir(files, ".")
	if err != nil {
		return fmt.Errorf("viewer files: %w", err)
	}
	for _, entry := range entries {
		data, err := fs.ReadFile(files, entry.Name())
		if err != nil {
			return fmt.Errorf("viewer files: %w", err)
		}
		target := filepath.Join(folder, entry.Name())
		err = os.WriteFile(target, data, safefile.PrivateFile)
		if err != nil {
			return fmt.Errorf("write %s: %w", target, err)
		}
		a.printf("wrote %s\n", target)
	}
	a.printf("Push it to GitHub Pages, then run: fusen viewer set https://<you>.github.io/<path>/\n")
	return nil
}
