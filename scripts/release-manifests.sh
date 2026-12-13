#!/usr/bin/env bash
# Fetches the release manifest (release-manifest.json) each named release attached, into a folder as
# <version>.json, where scripts/release-manifest.ts reads them (OPENBOT_RELEASE_MANIFESTS). A
# release that attached none is said, and skipped: the policy check says which it needed.
#
# ONE API request in all, however many releases are named: the repository's releases, listed once
# with their assets (a page per 100 releases), and each manifest downloaded from its release
# download URL on github.com, which is not the API. It used to be one `gh release download` per
# release: a GraphQL query, the release by its tag and the asset (two REST requests), so 38 releases
# cost 76 of the token's REST requests and 38 GraphQL points each time CI checked the release policy
# (every push to main, a release's pull request, and one that runs everything), measured on 12 Dec
# 2026; the repository's GITHUB_TOKEN has 1,000 REST requests an hour across every workflow
# (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
# scripts/release-manifests.test.ts holds it to one request against a stand-in for gh and GitHub.
#
# Usage: scripts/release-manifests.sh <owner/repo> <directory> < versions, one per line
# Needs gh (through scripts/gh.sh, with GH_TOKEN), curl and jq.
set -euo pipefail

repository="${1:?Name the repository, owner/repo}"
directory="${2:?Name the folder to write the release manifests into}"
mkdir -p "$directory"

# Each release's tag and its manifest's download URL, one line each.
if ! listing="$(bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" api --paginate --slurp "repos/$repository/releases?per_page=100")"; then
  echo "::warning::Could not list the releases of $repository, so no release manifest is fetched; the policy check says which it needed."
  listing="[]"
fi
urls="$(jq -r '.[][] | .tag_name as $tag | .assets[]? | select(.name == "release-manifest.json") | "\($tag) \(.browser_download_url)"' <<<"$listing")"

while IFS= read -r version; do
  [ -n "$version" ] || continue
  url="$(awk -v tag="$version" '$1 == tag { print $2; exit }' <<<"$urls")"
  if [ -z "$url" ]; then
    echo "$version attached no release manifest."
    continue
  fi
  if ! curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 \
    -o "$directory/$version.json" "$url"; then
    rm -f "$directory/$version.json"
    echo "::warning::Could not download $version's release manifest; the policy check says whether it needed it."
  fi
done
