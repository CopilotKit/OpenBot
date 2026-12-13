#!/usr/bin/env bash
# Whether a signing run builds a release or an internal build, for desktop/scripts/desktop-version.ts:
# prints `release` or `internal`.
#
# - A tag is a release, as it always was: Publish release signs a release from its tag when nothing
#   signed it at the cut.
# - A stable release PR's branch, `release/publish/vX.Y.Z`, is that release too. Release signing
#   (release-signing.yml) signs it there at the cut, beside the image builds, and Publish release
#   attaches what it signed once the release commit's tree is found to be the same tree
#   (scripts/release-signed-at-cut.ts). The branch must name the version package.json carries, or
#   the installer would say one version and the release another, so a mismatch fails here.
#   A candidate or beta's branch is not: its signed build is pinned to the images it is published
#   with, which do not exist until it is (desktop/scripts/signed-build.ts).
# - Anything else is an internal build, named after its commit.
#
# Reads GITHUB_REF and GITHUB_REF_TYPE, and package.json from the current directory's repository.
set -euo pipefail

if [ "${GITHUB_REF_TYPE:-}" = tag ]; then
  echo release
  exit 0
fi
ref="${GITHUB_REF:-}"
if [[ "$ref" =~ ^refs/heads/release/publish/v([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
  branch_version="${BASH_REMATCH[1]}"
  root="$(git rev-parse --show-toplevel)"
  package_version="$(jq -r .version "$root/package.json")"
  if [ "$package_version" != "$branch_version" ]; then
    echo "::error::${ref#refs/heads/} releases $branch_version, but package.json says $package_version." >&2
    exit 1
  fi
  echo release
  exit 0
fi
echo internal
