#!/bin/sh
# curl -fsSL https://getfusen.dev/install.sh | sh
# curl -fsSL https://getfusen.dev/install.sh | sh -s -- claude   (connects that agent without asking)
# Env: FUSEN_INSTALL_DIR (default ~/.local/bin), FUSEN_UPDATE_URL (release server).
set -eu

base="${FUSEN_UPDATE_URL:-https://api.github.com/repos/souvikinator/fusen}"
dir="${FUSEN_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "fusen install: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "unsupported system $(uname -s). fusen runs on macOS and Linux." ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "unsupported processor $(uname -m). fusen runs on amd64 and arm64." ;;
esac

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d ' ' -f 1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
  fail "need sha256sum or shasum to check the download."
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "Looking for the latest release..."
curl -fsSL -H "Accept: application/vnd.github+json" -o "$work/release.json" "${base%/}/releases/latest" ||
  fail "could not look up the latest release at $base."
release="$(tr -d '\n' <"$work/release.json")"

tag="$(printf '%s' "$release" | sed -n 's/.*"tag_name": *"\(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p')"
[ -n "$tag" ] || fail "the latest release has no usable version."

archive="fusen_${tag#v}_${os}_${arch}.tar.gz"

asset_url() {
  printf '%s' "$release" | grep -o '"browser_download_url": *"[^"]*"' |
    sed 's/^"browser_download_url": *"\(.*\)"$/\1/' | grep "/$1\$" | head -n 1
}

archive_url="$(asset_url "$archive")"
[ -n "$archive_url" ] || fail "release $tag has no build for $os $arch ($archive)."
checksums_url="$(asset_url checksums.txt)"
[ -n "$checksums_url" ] || fail "release $tag has no checksums.txt."

echo "Downloading fusen $tag for $os $arch..."
curl -fsSL -o "$work/$archive" "$archive_url" || fail "could not download $archive."
curl -fsSL -o "$work/checksums.txt" "$checksums_url" || fail "could not download checksums.txt."

want="$(awk -v name="$archive" '$2 == name || $2 == "*" name { print $1; exit }' "$work/checksums.txt")"
[ -n "$want" ] || fail "checksums.txt has no line for $archive."
got="$(sha256 "$work/$archive")"
[ "$got" = "$want" ] || fail "the download does not match its checksum, so it was not installed."

mkdir -p "$work/unpacked"
tar -xzf "$work/$archive" -C "$work/unpacked" fusen || fail "could not unpack $archive."

# Stage then rename, so a half-written fusen never runs.
mkdir -p "$dir" || fail "could not create $dir."
staged="$dir/.fusen-install-$$"
trap 'rm -rf "$work" "$staged"' EXIT
cp "$work/unpacked/fusen" "$staged" || fail "could not write to $dir."
chmod 0755 "$staged"
mv -f "$staged" "$dir/fusen" || fail "could not install into $dir."

echo "Installed $("$dir/fusen" --version) in $dir."

case ":$PATH:" in
  *":$dir:"*) ;;
  *)
    echo
    echo "$dir is not on your PATH. Add this line to your shell profile:"
    echo "  export PATH=\"$dir:\$PATH\""
    ;;
esac

echo
# This script may be coming in through stdin, so a question is asked on the terminal itself.
if [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
  "$dir/fusen" install "$@" </dev/tty
else
  "$dir/fusen" install "$@" </dev/null
fi
