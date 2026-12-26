#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../assets/brand"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"

shoot() {
  "$chrome" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor="$4" \
    --default-background-color=00000000 --virtual-time-budget=2000 --window-size="$3" --screenshot="$PWD/$2" "file://$PWD/$1" > /dev/null 2>&1
}

shoot banner.html banner-light.png 1280,240 2
shoot banner.html#dark banner-dark.png 1280,240 2
shoot og.html og.png 1200,630 1
shoot icon.html ../../site/static/favicon.png 96,96 1
shoot icon.html#touch ../../site/static/apple-touch-icon.png 180,180 1
shoot icon.html#touch ../../plugins/fusen/.claude-plugin/icon.png 180,180 4
