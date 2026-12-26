#!/usr/bin/env bash
set -euo pipefail

version="${1:-}"
if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: make release VERSION=vX.Y.Z (got '${version}')" >&2
  exit 1
fi

for variable in FUSEN_SITE_URL FUSEN_CLOUDFLARE_CLIENT_ID FUSEN_GITHUB_CLIENT_ID FUSEN_RELEASE_PUBLIC_KEY FUSEN_RELEASE_SIGNING_KEY; do
  if [[ -z "${!variable:-}" ]]; then
    echo "set $variable: releases link to the docs site, log in through fusen's OAuth clients and are signed" >&2
    exit 1
  fi
done

root="$(cd "$(dirname "$0")/.." && pwd)"

# Codex shows the plugin's version, so it follows fusen's.
manifest="$root/plugins/fusen/plugin.json"
if [[ "$(jq -r .version "$manifest")" != "${version#v}" ]]; then
  echo "set \"version\" in $manifest to ${version#v}" >&2
  exit 1
fi

out="$root/dist/release/$version"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

rm -rf "$out"
mkdir -p "$out"

# Stops macOS tar adding AppleDouble entries.
export COPYFILE_DISABLE=1

for os in darwin linux; do
  for arch in amd64 arm64; do
    archive="fusen_${version#v}_${os}_${arch}.tar.gz"
    echo "building $archive"
    CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath \
      -ldflags "$("$root/scripts/ldflags.sh" "$version")" -o "$work/fusen" "$root/cmd/fusen"
    chmod 0755 "$work/fusen"
    tar -C "$work" -czf "$out/$archive" fusen
  done
done

(cd "$out" && shasum -a 256 -- *.tar.gz | LC_ALL=C sort -k2 >checksums.txt)
(cd "$root" && go run ./cmd/release-sign sign "$out/checksums.txt")

echo "release files in $out:"
ls -l "$out"
