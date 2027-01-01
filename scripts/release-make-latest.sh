#!/usr/bin/env bash
# Makes a stable release Latest once every installer on it is signed, then checks the update feed
# the apps read when the release is Latest.
#
# Run from the repository root by the attach job of Desktop macOS signing and of Desktop Windows
# signing, after each has attached its signed installers. Whichever of the two finishes second
# makes the release Latest, so `releases/latest/download/<fixed name>` never serves an unsigned
# installer: until then it keeps serving the previous release's signed ones.
#
# Env:
#   RELEASE_TAG        the release, such as v0.3.0
#   MAKE_LATEST        `true` when publish-release.yml decided this release becomes Latest
#   GITHUB_REPOSITORY  and GH_TOKEN, for `gh`
#   FEED_RETRY_DELAY   seconds between reads of the update feed (default 15)
#   HOLD_LATEST        the repository variable RELEASE_HOLD_LATEST: release tags, separated by
#                      spaces or commas, that are signed and published but kept from Latest for a
#                      staged rollout, such as `v1.1.0`. Its rollout starts here.
#   RELEASE_SUMS       a file with the SHA-256 sums of the files that were tested, as
#                      scripts/release-sums.sh printed them
#
# A release that carries the native app (scripts/release-app.sh) is never published by a workflow.
# Once it carries every signed file it stays a draft, whichever attach was last, and a person
# publishes it, after testing it, by running this with RELEASE_SUMS: only while every file on it is
# still the one that was tested. Nothing is built, signed or uploaded again in between. Such a release
# is complete only with the regular builds too, and a regular.json that lists every platform
# (scripts/release-update-feed.sh): what an installed native app goes back to the regular app with.
#
# Two holds, for two jobs:
# - The branch release-hold-latest/<tag> holds a release for a check by hand, such as the signed
#   Mac build's proof. While it exists the release stays exactly as it is, a draft: nothing is
#   published and nothing is copied to downloads.copilotkit.ai. Deleting it and running this again
#   publishes the release and makes it Latest. The branch is read here, at the moment the release
#   would become Latest; the variable is not, since a run sees it as it was when the run was
#   dispatched. On 11 December 2026 v1.2.17 was added to RELEASE_HOLD_LATEST while its signing runs
#   were building, and the attach job still read the old value and made v1.2.17 Latest. So a hold
#   decided after signing started is the branch. A failed read of it fails the run rather than
#   publishing the release unasked; run it again.
# - RELEASE_HOLD_LATEST starts a staged rollout: the release is published not Latest and its
#   rollout files are copied (docs/releasing.md, "Staged rollout"). A rollout is only ever asked
#   for, never a side effect of the branch.
#
# A stable release is signed when it carries every fixed download name and a latest.json that lists
# every platform (scripts/release-update-feed.sh --platforms). On a stable release only the signing
# runs attach those: publish-release.yml attaches the unsigned installers under their versioned
# names alone (scripts/release-attach-installers.sh). Mac signing attaches both Mac names and lists
# both Mac archives in latest.json, and Windows signing attaches the Windows name and lists the
# Windows installer there. So a release never becomes Latest with a feed that leaves a platform
# behind: an app on it would never be offered the release, or any after it.
#
# Only when publish-release.yml said the release becomes Latest, and only when no newer release has
# become Latest since (scripts/release-becomes-latest.sh). Making it Latest also starts Downloads
# sync, so downloads.copilotkit.ai serves the same signed installers; the job needs `actions: write`.
# And it removes the installers of every older release from GitHub
# (scripts/release-older-installers.sh), with the job's `contents: write`.
#
# A stable release is a draft until this script publishes it (publish-release.yml creates it as one).
# Nobody without push access sees a draft, its assets or its download addresses, so nothing on it
# can be downloaded before it is signed, checked and Latest. This is the one place a stable release
# is published (scripts/release-draft.test.ts holds every workflow and script to it), in one of two
# ways, each a single edit:
# - made Latest: published and marked Latest together (`--draft=false --latest`), so there is no
#   moment where it is public and not yet Latest;
# - published not Latest (`--draft=false --latest=false`) once it carries every signed installer and
#   a full feed, when its staged rollout starts here (RELEASE_HOLD_LATEST), or when a newer release
#   is already Latest (a patch to an older line), so it can never be Latest.
# Everything that copies a release elsewhere, Downloads sync above all, reads it only once it is
# published, with a read-only token (scripts/release-draft.test.ts holds the sync to that). A
# release held by its branch, and a run that does not make the release Latest (signed again by hand,
# make-latest unset), leave a draft a draft.
set -euo pipefail

: "${RELEASE_TAG:?RELEASE_TAG must name the release}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the repository}"
make_latest="${MAKE_LATEST:-false}"
delay="${FEED_RETRY_DELAY:-15}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
older_failed=false

# Ends a run that got this far. The feed is checked whatever happened to the older installers, and
# a removal that failed then fails the run.
finish() {
  if [ "$older_failed" = true ]; then
    echo "::error::$RELEASE_TAG is Latest, but the installers of older releases were not all removed. Run scripts/release-older-installers.sh github again (docs/releasing.md, \"Older installers\")."
    exit 1
  fi
  exit 0
}

# Whether a feed is for `version` and lists `platform` with a URL and a signature.
lists() {
  jq -e --arg version "$2" --arg platform "$3" '
    .version == $version and
    ((.platforms // {})[$platform] | (.url | type) == "string" and (.url | length) > 0
      and (.signature | type) == "string" and (.signature | length) > 0)
  ' "$1" > /dev/null 2>&1
}

latest_tag() {
  local out
  if out="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name 2>&1)"; then
    printf '%s\n' "$out"
  elif grep -q 'HTTP 404' <<<"$out"; then
    printf '\n'
  else
    echo "::error::Could not read the current latest release: $out" >&2
    return 1
  fi
}

# Whether the release is still a draft. A tag lookup finds a draft only with push access, which the
# attach jobs' `contents: write` gives. Assigned first: a failure inside a command's argument would
# not stop the script.
draft="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release view "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --json isDraft --jq .isDraft)"

if [ "$make_latest" = true ] || [ "$draft" = true ]; then
  # Assigned first: a failure inside a command's argument would not stop the script.
  attached="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release view "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')"
  required="$("$root/scripts/release-download-names.sh" --all)"
  app="$(bash "$root/scripts/release-app.sh" "$RELEASE_TAG")"
  feeds=(latest.json)
  if [ "$app" = native ]; then
    feeds+=(regular.json)
    for name in OpenBot-regular-darwin-aarch64.app.tar.gz "OpenBot-regular_${RELEASE_TAG#v}_x64-setup.exe"; do
      required+=$'\n'"$name"$'\n'"$name.sig"
    done
  fi
  missing=()
  while IFS= read -r name; do
    if ! grep -qxF "$name" <<<"$attached"; then
      missing+=("$name")
    fi
  done < <(printf '%s\n' "${feeds[@]}" "$required")
  if [ "${#missing[@]}" -eq 0 ]; then
    feed="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/release-feed.XXXXXX")"
    for name in "${feeds[@]}"; do
      bash "$(dirname "${BASH_SOURCE[0]}")/retry.sh" gh release download "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --pattern "$name" --dir "$feed" --clobber
      while IFS= read -r platform; do
        if ! lists "$feed/$name" "${RELEASE_TAG#v}" "$platform"; then
          missing+=("$platform in $name")
        fi
      done < <("$root/scripts/release-update-feed.sh" --platforms)
    done
  fi
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "$RELEASE_TAG is not Latest yet: it still needs the signed ${missing[*]}. The signing run that attaches the last of them makes it Latest."
    if [ "$draft" = true ]; then echo "$RELEASE_TAG stays a draft until then."; fi
  else
    becomes="$(VERSION="$RELEASE_TAG" PRERELEASE=false "$root/scripts/release-becomes-latest.sh")"
    untested=false
    if [ -n "${RELEASE_SUMS:-}" ]; then
      tested="$(LC_ALL=C sort -k 2 "$RELEASE_SUMS")"
      now="$(bash "$root/scripts/release-sums.sh" "$RELEASE_TAG")"
      if [ "$tested" != "$now" ]; then
        echo "::error::The files on $RELEASE_TAG are not the ones in $RELEASE_SUMS, so nothing is published."
        diff <(echo "$tested") <(echo "$now") || true
        exit 1
      fi
      echo "Every file on $RELEASE_TAG is the one in $RELEASE_SUMS."
    elif [ "$app" = native ] && [ "$draft" = true ]; then
      untested=true
    fi
    held=false
    proof_hold=false
    holds="${HOLD_LATEST:-}"
    for hold in ${holds//,/ }; do
      if [ "$hold" = "$RELEASE_TAG" ]; then held=true; fi
    done
    # The hold as it is now, not as the run was dispatched with it.
    # Assigned first: a failure inside a command's argument would not stop the script.
    if ! markers="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" api "repos/$GITHUB_REPOSITORY/git/matching-refs/heads/release-hold-latest/$RELEASE_TAG" --jq '.[].ref' 2>&1)"; then
      echo "::error::Could not read whether $RELEASE_TAG is held back from Latest (release-hold-latest/$RELEASE_TAG): $markers. It is left as it is; run this again."
      exit 1
    fi
    if grep -qxF "refs/heads/release-hold-latest/$RELEASE_TAG" <<<"$markers"; then proof_hold=true; fi
    if [ "$proof_hold" = true ]; then
      # A hold for a by-hand check, such as the signed Mac build's proof: the release stays exactly
      # as it is, a draft, with nothing published and nothing copied to downloads.copilotkit.ai,
      # whatever RELEASE_HOLD_LATEST says. Deleting the branch and running this again publishes it
      # and makes it Latest (docs/releasing.md, "Which release is Latest").
      echo "$RELEASE_TAG is held for a check by hand (release-hold-latest/$RELEASE_TAG), so it stays as it is (draft: $draft), and nothing is copied. Delete the branch and run this again to publish it."
    elif [ "$untested" = true ]; then
      echo "$RELEASE_TAG carries every signed file and a full latest.json, and stays a draft until a person publishes it: save scripts/release-sums.sh's output, test those files, and run this with RELEASE_SUMS (docs/releasing.md, \"The native app\")."
    elif [ "$becomes" = true ] && [ "$held" = true ] && [ "$make_latest" = true ]; then
      # A staged rollout: the release is not Latest, so releases/latest,
      # downloads.copilotkit.ai/latest/ and both update feeds keep serving the release before it.
      # Its signed files go to rollout/<tag>/, which the edge function hands to the share of viewers
      # its key value store names (docs/releasing.md, "Staged rollout"). The rollout starts here, so
      # the release is published here, not Latest, now that it carries every signed installer and a
      # full feed: Downloads sync, which copies it, reads releases with a read-only token, and GitHub
      # shows a draft to nothing less than push access.
      if [ "$draft" = true ]; then
        bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest=false
      fi
      # Assigned first: a failure inside a command's argument would not stop the script.
      kept="$(latest_tag)"
      echo "$RELEASE_TAG is held back from Latest for a staged rollout (RELEASE_HOLD_LATEST), so $kept stays Latest and $RELEASE_TAG is published, not Latest, for its staged rollout."
      bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" workflow run downloads-sync.yml -R "$GITHUB_REPOSITORY" --ref main \
        -f tag="$RELEASE_TAG" -f rollout=true
      echo "Started Downloads sync, which copies its signed installers to downloads.copilotkit.ai/rollout/$RELEASE_TAG/."
    elif [ "$held" = true ]; then
      echo "$RELEASE_TAG is held back from Latest (RELEASE_HOLD_LATEST), so it stays as it is."
    elif [ "$becomes" = true ] && [ "$make_latest" != true ]; then
      # Signed again by hand without make-latest: Latest is not this run's to move, and a draft is
      # published only as it becomes Latest.
      echo "$RELEASE_TAG was not asked to become Latest (make-latest), so it stays as it is."
    elif [ "$becomes" = true ]; then
      # The security floor stays where the apps read it, beside latest.json on the Latest release
      # (scripts/release-security-floor.sh), so it is carried to this release before it becomes Latest.
      "$root/scripts/release-security-floor.sh" "$RELEASE_TAG"
      # Published and made Latest in one edit: a draft is never public before it is Latest.
      bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest
      # Read back: GitHub never makes a draft Latest, so an edit that left it one would otherwise
      # end here green, with the previous release still Latest and nobody told.
      now="$(latest_tag)"
      [ "$now" = "$RELEASE_TAG" ] || {
        echo "::error::$RELEASE_TAG was published and marked Latest, but GitHub's Latest release is still ${now:-none}. Mark it Latest on its release page, or run this again."
        exit 1
      }
      echo "$RELEASE_TAG is now published and the latest release."
      # downloads.copilotkit.ai mirrors the Latest release (scripts/downloads-sync.sh). An edit made
      # with the workflow's token starts no workflow, and a dispatch does, so the sync is started
      # here rather than by the release changing. It also runs every six hours in case this fails.
      bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" workflow run downloads-sync.yml -R "$GITHUB_REPOSITORY" --ref main
      echo "Started Downloads sync, which copies its signed installers to downloads.copilotkit.ai."
      # Main is never frozen. The sync clears a freeze marker left from before release branches once
      # this version or a newer one is Latest, and runs the release PRs' checks again
      # (scripts/release-freeze.ts sync).
      bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" workflow run release-freeze.yml -R "$GITHUB_REPOSITORY" --ref main -f action=sync
      echo "Started Release freeze's sync, which clears any leftover freeze marker."
      # A fresh install from an older installer lays out this release's server stack, which an
      # older app may not set up as it needs, so the installers of every older release go
      # (scripts/release-older-installers.sh). Their feeds, updater archives, image lists and
      # source stay, for the installs that update and repair from them. A failure here does not
      # stop the feed check below; the run fails after it, so it is seen and run again.
      if ! "$root/scripts/release-older-installers.sh" github; then
        older_failed=true
      fi
    elif [ "$draft" = true ]; then
      # A newer release is Latest, so this one never will be. It carries every signed installer and
      # a full feed, so it is published now, not Latest, and stays below the newer one.
      bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest=false
      echo "A newer release is already Latest, so $RELEASE_TAG is published, not Latest."
    else
      echo "A newer release is already Latest, so $RELEASE_TAG stays as it is."
    fi
  fi
fi

# Installed apps read only the Latest release's feed. A release that is not Latest, such as one
# still waiting for a signing run, a patch to an older line or a release signed again by hand, has
# nothing here to check.
current="$(latest_tag)"
if [ "$current" != "$RELEASE_TAG" ]; then
  echo "$RELEASE_TAG is not the latest release, so installed apps do not read its feed. Not checking it."
  finish
fi

# Read back what installed apps will read: the release's own feed, compiled into them, fetched the
# way they fetch it, redirects and all. An endpoint that answers with a web page, or a Latest release
# that is not this one, fails here instead of failing silently in every app. The apps ask
# downloads.copilotkit.ai first, which Downloads sync (started above) fills with a checked copy of
# this same file a few minutes later, and fall back to this one when it does not answer.
endpoint="$(jq -r '[.plugins.updater.endpoints[] | select(startswith("https://github.com/"))][0]' \
  "$root/desktop/src-tauri/tauri.macos-signing.conf.json")"
expected="${RELEASE_TAG#v}"
for attempt in 1 2 3 4 5; do
  # The asset may have been uploaded seconds ago; give the download redirect a moment to catch up.
  if curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 "$endpoint" -o feed.json; then
    unlisted=()
    while IFS= read -r platform; do
      if ! lists feed.json "$expected" "$platform"; then
        unlisted+=("$platform")
      fi
    done < <("$root/scripts/release-update-feed.sh" --platforms)
    if [ "${#unlisted[@]}" -eq 0 ]; then
      echo "$endpoint serves latest.json for $expected, for every platform."
      finish
    fi
  fi
  # FEED_RETRY_DELAY seconds, and up to half that again at random: GitHub's download address, not
  # ours, is asked again.
  if [ "$attempt" -lt 5 ]; then sleep "$((delay + RANDOM % (delay / 2 + 1)))"; fi
done
echo "::error::$endpoint does not serve a latest.json with version $expected and a signed file for every platform ($("$root/scripts/release-update-feed.sh" --platforms | paste -sd ' ' -))."
head -c 500 feed.json 2>/dev/null || true
exit 1
