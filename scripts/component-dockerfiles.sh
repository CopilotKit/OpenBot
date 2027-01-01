#!/usr/bin/env bash
# Builds every image the release publishes (IMAGES, the JSON list `component list` hands over from
# .github/published-images.json), side by side on one runner, and names every Dockerfile that does
# not build. ci.yml's `component dockerfiles` job.
#
# Each image is built as images.yml builds it for amd64, but only into the build cache
# (`type=cacheonly`): from its own cache scope (`<image>-amd64`), and back into it when WRITE_CACHE is
# "true" (main and the release's call; a pull request reads and never writes). Every build runs to
# its end, so one red run names every Dockerfile that broke, as the one-job-per-image matrix did.
#
# One runner, not one per image: on main a warm image takes 2 to 7 seconds to build, and its runner
# 0.1 to 1.7 minutes to start, so sixteen runners spent most of their time starting and setting up
# (main's 30 runs to 14 December 2026: 1.2 to 13 runner minutes a run starting them, 3.2 to 9 in
# their steps, of which the builds themselves were seconds). Docker's
# own way to build many images at once is one builder doing them concurrently (Bake); its fail-fast
# default would stop at the first broken image, so each build is its own `docker buildx build`
# against the one builder instead, and every result is read. Each runs through the images' own push
# script (.github/actions/push-image/push.sh), so one that stops moving is stopped and tried again,
# the last time without the cache: a cache never fails a Dockerfile that builds.
#
# Needs the gha cache's ACTIONS_* values in the environment, which a `run:` step does not get on
# its own (ci.yml exposes them first, as Docker's gha cache documentation says to).
set -uo pipefail

: "${IMAGES:?IMAGES must be the JSON list of images to build}"
logs="${RUNNER_TEMP:-/tmp}/component-dockerfiles"
mkdir -p "$logs"

mapfile -t images < <(jq -r '.[]' <<< "$IMAGES")
if [ "${#images[@]}" -eq 0 ]; then
  echo "::error::No images to build: IMAGES is an empty list."
  exit 1
fi

declare -A pids
for image in "${images[@]}"; do
  cache_to=""
  if [ "${WRITE_CACHE:-}" = true ]; then
    cache_to="type=gha,mode=max,ignore-error=true,scope=$image-amd64"
  fi
  PUSH_FILE="$image/Dockerfile" \
    PUSH_PLATFORMS=linux/amd64 \
    PUSH_OUTPUTS=type=cacheonly \
    PUSH_CACHE_FROM="type=gha,scope=$image-amd64" \
    PUSH_CACHE_TO="$cache_to" \
    bash .github/actions/push-image/push.sh > "$logs/$image.log" 2>&1 &
  pids[$image]=$!
done

failed=()
for image in "${images[@]}"; do
  if wait "${pids[$image]}"; then
    echo "::group::$image built"
    cat "$logs/$image.log"
    echo "::endgroup::"
  else
    failed+=("$image")
  fi
done

# The broken ones last and open, so the log ends on what failed.
for image in ${failed[@]+"${failed[@]}"}; do
  echo "----- $image: $image/Dockerfile does not build -----"
  cat "$logs/$image.log"
  echo "::error title=component dockerfile ($image)::$image/Dockerfile does not build (its log is above)."
done

echo "Built ${#images[@]} images, $(( ${#images[@]} - ${#failed[@]} )) passed, ${#failed[@]} failed${failed[*]:+: ${failed[*]}}."
[ "${#failed[@]}" -eq 0 ]
