# fusen gist viewer

Shows a page fusen published as a GitHub gist, on your own GitHub Pages, instead of
gistpreview.github.io.

1. Copy this folder into a GitHub Pages repo: `fusen viewer export <folder>`.
2. Push it. Say it ends up at `https://you.github.io/viewer/`.
3. Point fusen at it: `fusen viewer set https://you.github.io/viewer/`.

From then on, turning on **GitHub gist** in Share gives links like `https://you.github.io/viewer/?<gist id>`.

The page runs in a sandboxed frame with an origin of its own, so it can't read your site's
cookies or storage, or touch anything else you host. Gists are secret: anyone with the link can
see the page, nobody can find it. GitHub allows 60 unauthenticated API requests an hour per
network, which is plenty for sharing with a few people.
