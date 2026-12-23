#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
home="${FUSEN_HOME:-$HOME/.fusen}"

target="$(command -v fusen)" || {
  echo "no fusen on PATH to replace" >&2
  exit 1
}

revision="$(git -C "$root" rev-parse --short HEAD)"
if [[ -n "$(git -C "$root" status --porcelain)" ]]; then
  revision="$revision-dirty"
fi
version="dev-$revision-$(date -u +%Y%m%d%H%M%S)"

echo "building $version"
temporary="$(mktemp "$target.XXXXXX")"
trap 'rm -f "$temporary"' EXIT
go build -trimpath -ldflags "$("$root/scripts/ldflags.sh" "$version")" -o "$temporary" "$root/cmd/fusen"
chmod 0755 "$temporary"
mv -f "$temporary" "$target"

fusen stop --updating
mkdir -p "$home"
(nohup fusen serve >> "$home/server.log" 2>&1 < /dev/null &)

up() { curl -fs "http://127.0.0.1:${FUSEN_PORT:-4747}/health" > /dev/null; }
for _ in {1..50}; do
  up && break
  sleep 0.1
done
up || {
  echo "fusen did not start, see $home/server.log" >&2
  exit 1
}

if [[ -f "$home/cloudflare.json" ]]; then
  fusen connect cloudflare --yes
fi

fusen --version
fusen doctor
