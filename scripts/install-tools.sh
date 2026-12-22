#!/usr/bin/env bash
set -euo pipefail

GOLANGCI_LINT_VERSION=v2.16.0
DEADCODE_VERSION=v0.54.0
GOVULNCHECK_VERSION=v1.11.0
RUFF_VERSION=0.17.8

root="$(cd "$(dirname "$0")/.." && pwd)"
export GOBIN="$root/.tools/bin"
# Build the tools with the repo's Go: a tool built with an older Go refuses to read newer code.
GOTOOLCHAIN="go$(cd "$root" && go list -m -f '{{.GoVersion}}')"
export GOTOOLCHAIN
mkdir -p "$GOBIN"

go install "github.com/golangci/golangci-lint/v2/cmd/golangci-lint@${GOLANGCI_LINT_VERSION}"
go install "golang.org/x/tools/cmd/deadcode@${DEADCODE_VERSION}"
go install "golang.org/x/vuln/cmd/govulncheck@${GOVULNCHECK_VERSION}"

python3 -m venv "$root/.tools/python"
"$root/.tools/python/bin/pip" install --quiet --disable-pip-version-check "ruff==${RUFF_VERSION}"

"$GOBIN/golangci-lint" --version
"$root/.tools/python/bin/ruff" --version
