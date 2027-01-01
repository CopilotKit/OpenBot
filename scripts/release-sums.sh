#!/usr/bin/env bash
# The SHA-256 of every file on a release, as GitHub reports it, one `<sha256>  <name>` a line, by
# name: what `shasum -a 256 -c` reads. For a draft, with push access.
#
# The sums of the files that were tested are what scripts/release-make-latest.sh publishes a native
# release by (RELEASE_SUMS), so the files that go out are the files that were tested.
#
# Usage: bash scripts/release-sums.sh <tag>
#   GITHUB_REPOSITORY  and GH_TOKEN (or gh's own sign-in), for `gh`
set -euo pipefail

tag="${1:?Usage: release-sums.sh <tag>}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the repository}"
# Assigned first: a failure inside a pipe's first command is clearer on its own line.
sums="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release view "$tag" -R "$GITHUB_REPOSITORY" \
  --json assets --jq '.assets[] | "\(.digest // "" | ltrimstr("sha256:"))  \(.name)"')"
if [ -z "$sums" ] || grep -qvE '^[0-9a-f]{64}  [^/]+$' <<<"$sums"; then
  echo "::error::GitHub does not report a SHA-256 for every file on $tag." >&2
  exit 1
fi
# Without the security floor, which is put on the release as it is published
# (scripts/release-security-floor.sh) and which every app verifies itself.
grep -v '  security-floor\.json$' <<<"$sums" | LC_ALL=C sort -k 2
