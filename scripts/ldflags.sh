#!/usr/bin/env bash
# scripts/ldflags.sh [version]
set -euo pipefail

flags="-X main.site=${FUSEN_SITE_URL:-}"
flags+=" -X main.cloudflareClient=${FUSEN_CLOUDFLARE_CLIENT_ID:-}"
flags+=" -X main.githubClient=${FUSEN_GITHUB_CLIENT_ID:-}"
flags+=" -X main.releaseKey=${FUSEN_RELEASE_PUBLIC_KEY:-}"
if [[ -n "${1:-}" ]]; then
  flags="-X main.version=$1 $flags"
fi
printf '%s\n' "$flags"
