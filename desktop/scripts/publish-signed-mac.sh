#!/usr/bin/env bash
# Attaches a signed Mac build to its release, and makes a stable release Latest once it is there.
#
# Run from the repository root by the `publish` job of desktop-macos-signing.yml, with both
# architectures' signed artifacts merged into $ARTIFACTS, and by release-signing.yml's
# `attach-native` with the native Apple silicon build.
#
# Env:
#   RELEASE_TAG        the release to attach to, such as v0.3.0
#   MAKE_LATEST        `true` when publish-release.yml decided this release becomes Latest
#   GITHUB_REPOSITORY  and GH_TOKEN, for `gh`
#   ARTIFACTS          the signed artifacts (default `artifacts`)
#   FEED_RETRY_DELAY   seconds between reads of the update feed (default 15)
#
# A candidate or beta was built pinned to its own release (desktop/scripts/signed-build.ts), with
# no updater, so only its .dmg files are attached: it has no updater archive and no latest.json,
# and it never becomes Latest.
#
# A stable release that carries the native app (scripts/release-app.sh) takes Apple silicon from the
# native build and Intel from the regular one, in the same latest.json. Of the regular build the
# Intel files are attached, and the Apple silicon archive under a name of its own, for regular.json
# alone (scripts/release-update-feed.sh). The native build is attached only once it is this
# release's own (scripts/release-native-build.sh). So neither ever stands in for the other.
#
# A stable release is created as a draft. It is published and becomes Latest, in one edit, once
# both signing runs have attached their installers, here or in Desktop Windows signing, whichever
# finishes second (scripts/release-make-latest.sh). Its installers and their signatures go up
# first, latest.json last (scripts/release-update-feed.sh refuses to name a file not yet there). So `releases/latest` never serves an ad-hoc build that macOS
# refuses, an unsigned Windows installer, or a release with no Intel installer. Only when
# publish-release.yml said it should, and only when no newer release has become Latest since.
#
# Every .dmg is attached twice, in one upload: under the name Tauri gave it, replacing the ad-hoc
# one, and under its fixed download name (scripts/release-download-names.sh), so the address a web
# page links to serves the signed build too. Both happen before the release can become Latest.
set -euo pipefail

: "${RELEASE_TAG:?RELEASE_TAG must name the release}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the repository}"
artifacts="${ARTIFACTS:-artifacts}"
make_latest="${MAKE_LATEST:-false}"
delay="${FEED_RETRY_DELAY:-15}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

version="$(jq -r .version "$artifacts/build-version.json")"
if [ "$version" != "${RELEASE_TAG#v}" ]; then
  echo "::error::The signed build is version $version, not ${RELEASE_TAG#v}. Sign the release from its tag."
  exit 1
fi
pinned="$(jq -r '.pinned // empty' "$artifacts/build-version.json")"
bash "$root/scripts/gh.sh" release view "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" > /dev/null

# The platforms this build is attached for, and the disk image of it that is left out.
platforms=(darwin-aarch64 darwin-x86_64)
left_out=""
regular=""
if [ -z "$pinned" ]; then
  app="$(bash "$root/scripts/release-app.sh" "$RELEASE_TAG")"
  if [ -n "$(jq -r '.pinnedImages // empty' "$artifacts/build-version.json")" ]; then
    bash "$root/scripts/release-native-build.sh" "$artifacts/build-version.json"
    platforms=(darwin-aarch64)
    left_out="_x64.dmg"
  elif [ "$app" = native ]; then
    echo "$RELEASE_TAG carries the native app for Apple silicon, so the regular build gives it the Intel files, and the Apple silicon archive for regular.json alone."
    regular=OpenBot-regular-darwin-aarch64.app.tar.gz
    platforms=(darwin-x86_64)
    left_out="_aarch64.dmg"
  fi
fi

images=()
while IFS= read -r image; do
  if [ -n "$left_out" ] && [[ "$image" == *"$left_out" ]]; then continue; fi
  images+=("$image")
done < <(find "$artifacts" -maxdepth 1 -type f -name '*.dmg' | sort)
if [ "${#images[@]}" -eq 0 ]; then
  echo "::error::No signed .dmg in $artifacts."
  exit 1
fi
fixed_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/download-names.XXXXXX")"
uploads=("${images[@]}")
for image in "${images[@]}"; do
  # Assigned first: a failure inside a command's argument would not stop the script.
  fixed="$("$root/scripts/release-download-names.sh" "$image")"
  if [ -e "$fixed_dir/$fixed" ]; then
    echo "::error::Two signed images would both be published as $fixed."
    exit 1
  fi
  cp "$image" "$fixed_dir/$fixed"
  uploads+=("$fixed_dir/$fixed")
done

if [ -n "$pinned" ]; then
  if [ "$pinned" != "$RELEASE_TAG" ]; then
    echo "::error::The signed build is pinned to $pinned, not to $RELEASE_TAG."
    exit 1
  fi
  bash "$root/scripts/gh.sh" release upload "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" "${uploads[@]}" --clobber
  echo "Attached the signed installers of $RELEASE_TAG, pinned to its own images. A pinned build has no update feed and never becomes Latest."
  exit 0
fi

archives=()
feed=()
for platform in "${platforms[@]}"; do
  archive="$artifacts/OpenBot-$platform.app.tar.gz"
  archives+=("$archive" "$archive.sig")
  feed+=("$platform=$archive")
done
if [ -n "$regular" ]; then
  cp "$artifacts/OpenBot-darwin-aarch64.app.tar.gz" "$fixed_dir/$regular"
  cp "$artifacts/OpenBot-darwin-aarch64.app.tar.gz.sig" "$fixed_dir/$regular.sig"
  archives+=("$fixed_dir/$regular" "$fixed_dir/$regular.sig")
fi
bash "$root/scripts/gh.sh" release upload "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" "${archives[@]}" --clobber
bash "$root/scripts/gh.sh" release upload "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" "${uploads[@]}" --clobber

# Each archive into latest.json, written from its real `.sig` file, beside the platforms another
# attach listed there, whether it ran first or runs next.
VERSION="$version" "$root/scripts/release-update-feed.sh" "${feed[@]}"
if [ -n "$regular" ]; then
  FEED=regular.json VERSION="$version" "$root/scripts/release-update-feed.sh" \
    "darwin-aarch64=$fixed_dir/$regular" "${feed[@]}"
fi

# Latest once Windows signing has attached its installer and listed it too, and the feed check when
# it is.
MAKE_LATEST="$make_latest" FEED_RETRY_DELAY="$delay" "$root/scripts/release-make-latest.sh"
