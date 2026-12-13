#!/usr/bin/env bash
# Puts each image named into Docker before anything needs it, pulling through scripts/retry.sh the
# ones Docker does not have yet. Then a `docker run --pull=never`, a Compose `up --pull never` or a
# `k3d cluster create` finds the image here and never pulls it itself, once and unretried.
#
# A pull fails for a moment like any other download: a runner's DNS lookup of the registry timing out
# once is enough. dockerd's --max-download-attempts retries a layer's download, not the lookup of the
# image (https://docs.docker.com/reference/cli/dockerd/). scripts/ci-downloads.test.ts holds every
# workflow and CI script to pulling through here, or through retry some other way.
#
# Usage: scripts/pull-image.sh <image> [<image>...]
# PULL_IMAGE_SECONDS (default 300) is how long one try may take before it is stopped and tried
# again, so a pull that stalls does not hold the run. RETRY_ATTEMPTS and RETRY_FIRST_DELAY are
# scripts/retry.sh's.
set -uo pipefail
if [ "$#" = 0 ]; then
  echo "Name the image to pull." >&2
  exit 2
fi
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
seconds="${PULL_IMAGE_SECONDS:-300}"
# GNU timeout where there is one (every Linux runner); a Mac without coreutils pulls without a limit.
limit=()
if command -v timeout >/dev/null 2>&1; then
  limit=(timeout --kill-after=10s "${seconds}s")
fi
for image in "$@"; do
  if docker image inspect "$image" >/dev/null 2>&1; then
    continue
  fi
  bash "$here/retry.sh" ${limit[@]+"${limit[@]}"} docker pull -q "$image" >/dev/null || exit $?
done
