#!/usr/bin/env bash
# Writes this signing run's platforms into the release's latest.json, keeping the other run's.
#
# Usage: release-update-feed.sh <platform>=<file> ...
#        release-update-feed.sh --platforms    every platform a stable release's feed must list
#
# Run from the repository root by the attach job of Desktop macOS signing (darwin-aarch64 and
# darwin-x86_64, each its .app.tar.gz) and of Desktop Windows signing (windows-x86_64, its signed
# -setup.exe), after each has uploaded the files it names.
#
# Env:
#   RELEASE_TAG        the release, such as v0.3.0
#   VERSION            the version those files are, such as 0.3.0
#   FEED               the feed to write: latest.json (default) or regular.json
#   GITHUB_REPOSITORY  and GH_TOKEN, for `gh`
#
# regular.json is the same feed for the regular app, on a release that carries the native app for
# Apple silicon and Windows (scripts/release-app.sh): what an installed native app reads to put the
# regular app back. There these two platforms name the regular builds, under names of their own
# (OpenBot-regular...), and darwin-x86_64 the one Intel archive. latest.json never names a regular
# build of these two, and regular.json never a native one. The native app takes only a signature
# that carries the version, so a file without one is not listed there.
#
# latest.json is the whole updater. It names a version and, for each platform, the URL of the file
# the updater installs there and that file's minisign signature, which is the content of the
# `<file>.sig` beside it. The app refuses any file whose signature does not verify against the
# public key it was built with. Tauri reads the whole feed before it looks for its own platform, so
# every entry must be complete.
#
# Two runs write one file. Each reads the latest.json already on the release, keeps the other's
# platforms when it describes the same version, replaces its own, and uploads it again. The two
# attach jobs share the concurrency group `release-attach-<tag>`, so they never run at once and the
# second always finds the first one's entries. The release becomes Latest only once its feed lists
# every platform below (scripts/release-make-latest.sh).
set -euo pipefail

# Every platform a stable release's feed lists: the keys the updater looks up, `{os}-{arch}`.
platforms() {
  printf '%s\n' darwin-aarch64 darwin-x86_64 windows-x86_64
}
if [ "${1:-}" = --platforms ]; then
  platforms
  exit 0
fi

: "${RELEASE_TAG:?RELEASE_TAG must name the release}"
: "${VERSION:?VERSION must name the version the files are}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the repository}"
if [ "$#" -eq 0 ]; then
  echo "usage: release-update-feed.sh <platform>=<file> ..." >&2
  exit 1
fi
feed_name="${FEED:-latest.json}"
case "$feed_name" in
  latest.json | regular.json) ;;
  *)
    echo "::error::$feed_name is not an update feed: latest.json or regular.json."
    exit 1
    ;;
esac
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/update-feed.XXXXXX")"
base="https://github.com/$GITHUB_REPOSITORY/releases/download/$RELEASE_TAG"

ours='{}'
listed=()
for entry in "$@"; do
  platform="${entry%%=*}"
  file="${entry#*=}"
  if [ "$platform" = "$entry" ] || [ -z "$platform" ] || [ -z "$file" ]; then
    echo "::error::$entry is not <platform>=<file>."
    exit 1
  fi
  if ! platforms | grep -xF "$platform" >/dev/null; then
    echo "::error::$platform is not a platform the update feed lists. Add it to scripts/release-update-feed.sh."
    exit 1
  fi
  if [ ! -s "$file" ] || [ ! -s "$file.sig" ]; then
    echo "::error::$file and its signature $file.sig must both be there to be listed for $platform."
    exit 1
  fi
  # Each feed names its own app's builds. Intel has one build, which both name.
  named=latest.json
  if [[ "$(basename "$file")" == OpenBot-regular* ]]; then named=regular.json; fi
  if [ "$platform" != darwin-x86_64 ] && [ "$named" != "$feed_name" ]; then
    echo "::error::$(basename "$file") is a file for $named, so $feed_name does not name it for $platform."
    exit 1
  fi
  if [ "$feed_name" = regular.json ]; then
    fields="$(base64 -d < "$file.sig" 2> /dev/null | sed -n 's/^trusted comment: //p' | tr '\t' '\n' || true)"
    if ! grep -qxF "version:$VERSION" <<<"$fields"; then
      echo "::error::$(basename "$file").sig does not carry version $VERSION, so the native app would refuse it. Sign it with desktop/scripts/sign-update-archive.sh."
      exit 1
    fi
  fi
  ours="$(jq -n \
    --argjson ours "$ours" \
    --arg platform "$platform" \
    --arg signature "$(cat "$file.sig")" \
    --arg url "$base/$(basename "$file")" \
    '$ours + { ($platform): { signature: $signature, url: $url } }')"
  listed+=("$(basename "$file")" "$(basename "$file").sig")
done

# What the other signing run wrote, when it has run. Assigned first: a failure inside a command's
# argument would not stop the script.
assets="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release view "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')"

# The feed goes up last, after every file it names: a reader never finds it naming a download that
# is not there yet. So each file this run lists, and its signature, must already be on the release
# (the callers upload them first; scripts/release-draft.test.ts holds them to that order).
for name in "${listed[@]}"; do
  if ! grep -qxF "$name" <<<"$assets"; then
    echo "::error::$name is not on $RELEASE_TAG yet, so $feed_name, which would name it, was not written. Attach it first."
    exit 1
  fi
done
theirs='{}'
if grep -qxF "$feed_name" <<<"$assets"; then
  bash "$(dirname "${BASH_SOURCE[0]}")/retry.sh" gh release download "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --pattern "$feed_name" --dir "$work" --clobber
  if ! jq -e '(.platforms // {}) | type == "object"' "$work/$feed_name" > /dev/null 2>&1; then
    echo "::error::The $feed_name on $RELEASE_TAG is not an update feed. Remove it from the release and sign again."
    exit 1
  fi
  if [ "$(jq -r '.version' "$work/$feed_name")" = "$VERSION" ]; then
    theirs="$(jq '.platforms // {}' "$work/$feed_name")"
    # The other run's downloads on this release must still be there too.
    while IFS= read -r url; do
      if [[ "$url" == "$base/"* ]] && ! grep -qxF "${url#"$base/"}" <<<"$assets"; then
        echo "::error::$feed_name on $RELEASE_TAG names ${url#"$base/"}, which is not on the release. Sign that platform again."
        exit 1
      fi
    done < <(jq -r '.[] | .url // empty' <<<"$theirs")
  else
    echo "The $feed_name on $RELEASE_TAG describes version $(jq -r '.version' "$work/$feed_name"), not $VERSION, so none of its platforms are kept."
  fi
fi

# The notes are the changelog section a person wrote, the same ones the release carries.
notes="$(awk -v v="## ${VERSION%%-*}" '$0==v{f=1;next} /^## /{if(f)exit} f' "$root/CHANGELOG.md")"
jq -n \
  --arg version "$VERSION" \
  --arg notes "$notes" \
  --arg pub_date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson platforms "$(jq -n --argjson theirs "$theirs" --argjson ours "$ours" '$theirs + $ours')" \
  '{ version: $version, notes: $notes, pub_date: $pub_date, platforms: $platforms }' \
  > "$feed_name"
cat "$feed_name"

bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release upload "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" "$feed_name" --clobber
missing=()
while IFS= read -r platform; do
  if ! jq -e --arg platform "$platform" '.platforms | has($platform)' "$feed_name" > /dev/null; then
    missing+=("$platform")
  fi
done < <(platforms)
if [ "${#missing[@]}" -gt 0 ]; then
  echo "$feed_name on $RELEASE_TAG lists $(jq -r '.platforms | keys | join(", ")' "$feed_name"). The other signing run adds ${missing[*]}."
else
  echo "$feed_name on $RELEASE_TAG lists every platform."
fi
