-include .env
export FUSEN_SITE_URL FUSEN_CLOUDFLARE_CLIENT_ID FUSEN_GITHUB_CLIENT_ID FUSEN_RELEASE_PUBLIC_KEY FUSEN_RELEASE_SIGNING_KEY CLOUDFLARE_PAGES_PROJECT CLOUDFLARE_DEMO_PROJECT

TOOLS := $(CURDIR)/.tools/bin
LINT := $(TOOLS)/golangci-lint
DEADCODE := $(TOOLS)/deadcode
VULNCHECK := $(TOOLS)/govulncheck
RUFF := $(CURDIR)/.tools/python/bin/ruff
PKGS := ./cmd/... ./internal/... ./plugins/... ./web/...
# deadcode and govulncheck read the standard library GOROOT and PATH point at, which must be the repo's Go.
REPO_GO = GOROOT="$$(go env GOROOT)" PATH="$$(go env GOROOT)/bin:$$PATH"

.PHONY: build test lint vuln fmt tools check check-js release install-dev e2e e2e-agents e2e-worker e2e-cloud doc-shots docs docs-build docs-deploy demo demo-build demo-deploy e2e-demo brand plugin-packages clean

build:
	go build -trimpath -ldflags "$$(scripts/ldflags.sh)" -o dist/fusen ./cmd/fusen

test:
	go test -race -count=1 $(PKGS)

# deadcode exits 0 on findings, so fail on any output.
lint: $(LINT) $(DEADCODE) $(RUFF)
	go vet $(PKGS)
	$(LINT) run $(PKGS)
	@dead="$$($(REPO_GO) $(DEADCODE) -test $(PKGS))" || exit 1; test -z "$$dead" || { echo "$$dead"; echo "unreachable code found: delete it"; exit 1; }
	$(RUFF) check .
	$(RUFF) format --check .

# Needs the network: it reads the Go and npm vulnerability databases.
vuln: $(VULNCHECK)
	$(REPO_GO) $(VULNCHECK) $(PKGS)
	npm audit

fmt: $(LINT) $(RUFF)
	$(LINT) fmt $(PKGS)
	$(RUFF) format .

check-js: build
	npm run check

check: lint test check-js

# make release VERSION=v1.2.3
release:
	./scripts/release.sh "$(VERSION)"

install-dev:
	./scripts/install-dev.sh

# The page and everything around it, clicked through in Chrome, with no agent.
e2e: FUSEN_SITE_URL = https://fusen.example/
e2e: build
	npx playwright test -c e2e/playwright.config.js --project web

# The same, then real agents against a fake model. Needs the agents and tmux too.
e2e-agents: FUSEN_SITE_URL = https://fusen.example/
e2e-agents: build
	npx playwright test -c e2e/playwright.config.js

e2e-worker:
	FUSEN_WORKER_E2E=1 go test -count=1 -run TestWorkerOnWrangler ./internal/cloudflare

# The one check against the real Cloudflare: CLOUDFLARE_API_TOKEN=... E2E_CF_ACCOUNT=... make e2e-cloud
e2e-cloud: build
	node scripts/e2e-cloud.mjs dist/fusen

# make doc-shots [VERSION=v1.2.3]
doc-shots:
	go build -trimpath -ldflags "$$(scripts/ldflags.sh $(or $(VERSION),dev))" -o dist/fusen-shots ./cmd/fusen
	node scripts/doc-shots.mjs dist/fusen-shots

# Previews stay in memory, away from the folders that get deployed.
docs:
	HUGO_PARAMS_DEMO="$(or $(FUSEN_DEMO_URL),http://localhost:1314/)" hugo server --renderToMemory --source site

# GA_MEASUREMENT_ID is the website's Google Analytics ID, handed to Hugo as its own setting. Without one the pages
# carry no analytics code. Only this build and the demo's take it: `make docs` and `make demo` preview without it.
docs-build:
	$(if $(FUSEN_SITE_URL),,$(error set FUSEN_SITE_URL to the docs site's address))
	$(if $(FUSEN_DEMO_URL),,$(error set FUSEN_DEMO_URL to the demo's address))
	HUGO_PARAMS_DEMO="$(FUSEN_DEMO_URL)" HUGO_SERVICES_GOOGLEANALYTICS_ID="$(GA_MEASUREMENT_ID)" hugo --minify --source site --cleanDestinationDir --baseURL "$(FUSEN_SITE_URL)"

docs-deploy: docs-build
	$(if $(CLOUDFLARE_PAGES_PROJECT),,$(error set CLOUDFLARE_PAGES_PROJECT to the Pages project's name))
	npx --yes wrangler@4 pages deploy site/public --project-name "$(CLOUDFLARE_PAGES_PROJECT)" --branch main

# The demo is a page anyone can comment on without installing fusen. It is the docs site's Hugo project with settings
# of its own on top (demo/hugo.toml), and runs next to `make docs`.
DEMO := --source site --config hugo.toml,../demo/hugo.toml

demo:
	HUGO_PARAMS_HOME="$(or $(FUSEN_SITE_URL),http://localhost:1313/)" hugo server --renderToMemory --port 1314 $(DEMO)

demo-build:
	$(if $(FUSEN_SITE_URL),,$(error set FUSEN_SITE_URL to the docs site's address))
	$(if $(FUSEN_DEMO_URL),,$(error set FUSEN_DEMO_URL to the demo's address))
	HUGO_PARAMS_HOME="$(FUSEN_SITE_URL)" HUGO_SERVICES_GOOGLEANALYTICS_ID="$(GA_MEASUREMENT_ID)" hugo --minify $(DEMO) --cleanDestinationDir --baseURL "$(FUSEN_DEMO_URL)"

demo-deploy: demo-build
	$(if $(CLOUDFLARE_DEMO_PROJECT),,$(error set CLOUDFLARE_DEMO_PROJECT to the Pages project's name))
	npx --yes wrangler@4 pages deploy demo/public --project-name "$(CLOUDFLARE_DEMO_PROJECT)" --branch main

# The demo as it is deployed, clicked through in Chrome.
e2e-demo: FUSEN_SITE_URL = https://fusen.example/
e2e-demo: FUSEN_DEMO_URL = http://demo.test/
e2e-demo: demo-build
	npx playwright test -c e2e/demo.config.js

brand:
	./scripts/render-brand.sh

# The plugin for Hermes' catalog (plugins/hermes) and Pi's npm package (dist/pi-fusen), made from plugins/fusen.
plugin-packages:
	node scripts/plugin-packages.mjs

tools:
	./scripts/install-tools.sh

$(LINT) $(DEADCODE) $(VULNCHECK) $(RUFF):
	./scripts/install-tools.sh

clean:
	rm -rf dist
