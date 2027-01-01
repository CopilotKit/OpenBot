#!/usr/bin/env bash
# Which app a release carries for Apple silicon and Windows x64: `native` (the native Self-Contained
# app) or `regular`. An Intel Mac always gets the regular app.
#
# The one place it is decided is desktop/release-app.json, in the release's own commit, so changing
# it takes a reviewed pull request and a new release. `regular` there gives every platform the
# regular app, signed at the cut, as before the native app shipped. Nothing falls back from one to
# the other: the attach scripts refuse a build of the other kind
# (desktop/scripts/publish-signed-mac.sh, publish-signed-windows.sh).
#
# A candidate or beta carries the regular app, pinned to its own images.
#
# Usage: bash scripts/release-app.sh <tag>
#   RELEASE_APP_FILE   another file to read (the tests')
set -euo pipefail

tag="${1:?Usage: release-app.sh <tag>}"
if [[ "$tag" == *-* ]]; then
  echo regular
  exit 0
fi
file="${RELEASE_APP_FILE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/desktop/release-app.json}"
app="$(jq -r '.appleSiliconAndWindows // empty' "$file")"
case "$app" in
  native | regular) echo "$app" ;;
  *)
    echo "::error::$file names '$app' for Apple silicon and Windows, not native or regular." >&2
    exit 1
    ;;
esac
