#!/usr/bin/env bash
# Whether a signed native build is the one this release ships, before anything of it is attached:
# - the release carries the native app (scripts/release-app.sh), and is still a draft, so a file
#   people already download is never replaced;
# - the build compiled in exactly this release's images: its record names the release
#   (`pinnedImages`) and the SHA-256 of the list it compiled in (`pinnedImagesSha256`), and that is
#   the SHA-256 of the container-images.json on the release, byte for byte;
# - it was built from the release's commit.
#
# Usage: bash scripts/release-native-build.sh <build-version.json>
#   RELEASE_TAG, GITHUB_REPOSITORY, GH_TOKEN   the release; the token needs push access to see a draft
set -euo pipefail

record="${1:?Usage: release-native-build.sh <build-version.json>}"
: "${RELEASE_TAG:?RELEASE_TAG must name the release}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the repository}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

refuse() {
  echo "::error::$1"
  exit 1
}

app="$(bash "$here/release-app.sh" "$RELEASE_TAG")"
[ "$app" = native ] || refuse "$RELEASE_TAG carries the regular app (desktop/release-app.json), and this build is the native one."
images="$(jq -r '.pinnedImages // empty' "$record")"
[ "$images" = "$RELEASE_TAG" ] || refuse "The native build carries the images of ${images:-no release}, not of $RELEASE_TAG."
draft="$(bash "$here/gh.sh" release view "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --json isDraft --jq .isDraft)"
[ "$draft" = true ] || refuse "$RELEASE_TAG is already published, and its native files are the ones that were tested. They are not replaced."

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/release-images.XXXXXX")"
trap 'rm -rf "$work"' EXIT
bash "$here/retry.sh" gh release download "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --pattern container-images.json --dir "$work" --clobber
sum="$(shasum -a 256 "$work/container-images.json" | cut -d ' ' -f 1)"
compiled="$(jq -r '.pinnedImagesSha256 // empty' "$record")"
[ "$compiled" = "$sum" ] || refuse "The image list compiled into the native build (SHA-256 ${compiled:-not recorded}) is not the container-images.json of $RELEASE_TAG ($sum)."
commit="$(jq -r .commit "$work/container-images.json")"
source="$(jq -r '.sourceSha // empty' "$record")"
[ "$source" = "$commit" ] || refuse "The native build was built from ${source:-an unknown commit}, not from $RELEASE_TAG's $commit."
echo "The native build carries the container-images.json of $RELEASE_TAG, byte for byte ($sum)."
