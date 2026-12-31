#!/usr/bin/env bash
# Builds an image and pushes it, or writes a build cache, and tries again when the registry stops
# answering (build-retry.sh, beside this). action.yml gives the settings as PUSH_*;
# scripts/component-dockerfiles.sh runs this for each image it builds.
#
# 26 Dec 2026: an image was built in 46 seconds, then "pushing layers" to ghcr.io said nothing for 14
# minutes, until the step's own limit. The same push took 6 seconds on the next try. BuildKit tries a
# push again on an error (a 5xx, a dropped connection: util/resolver/retryhandler) but puts no limit
# on one that is never answered (util/push/push.go), and docker/build-push-action has no setting for
# either.
#
# So, for each try:
#  - A STALLED ONE IS STOPPED once it has printed nothing new for PUSH_STALL_SECONDS (120), and so is its
#    builder, whose dead connection the next try would otherwise share. The longest a healthy build
#    here went quiet was 73 seconds (42 image builds, 14 to 22 Dec 2026).
#  - THE NEXT TRY BUILDS NOTHING AGAIN: the builder keeps every finished layer in a volume of its own
#    (https://docs.docker.com/build/builders/drivers/docker-container/), and the registry the layers it
#    accepted, so only the rest is pushed.
#  - Three tries in all, a random wait before each (full jitter, up to 30 and then 60 seconds).
#  - A REFUSAL FAILS AT ONCE, as does a build that is broken.
#
# A build cache only saves time, so it never costs an image or a job: after two stalled tries the last
# one leaves the cache out. A build that pushes nothing does not stop its builder, since other builds
# may be running on it (component-dockerfiles.sh).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/push-image.XXXXXX")"
log="$work/log"
metadata="$work/metadata.json"
touch "$log"

if [ -n "${PUSH_CACHE_ENV:-}" ]; then
  # shellcheck disable=SC1090
  . "$PUSH_CACHE_ENV"
  rm -f "$PUSH_CACHE_ENV"
fi

args=(--progress plain --metadata-file "$metadata")
# `each <flag> <lines>`: the flag once for every line that is not blank.
each() {
  local line
  while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [ -n "$line" ]; then args+=("$1" "$line"); fi
  done <<<"$2"
}
each --file "${PUSH_FILE:-}"
each --platform "${PUSH_PLATFORMS:-}"
each --build-arg "${PUSH_BUILD_ARGS:-}"
each --output "${PUSH_OUTPUTS:-}"
args+=("--provenance=${PUSH_PROVENANCE:-false}" "--sbom=${PUSH_SBOM:-false}")
pushes=false
if [[ "${PUSH_OUTPUTS:-}" == *push=true* ]]; then pushes=true; fi
uncached=("${args[@]}" "${PUSH_CONTEXT:-.}")
each --cache-from "${PUSH_CACHE_FROM:-}"
each --cache-to "${PUSH_CACHE_TO:-}"
args+=("${PUSH_CONTEXT:-.}")

export BUILD_STALL_SECONDS="${PUSH_STALL_SECONDS:-120}"
export BUILD_RETRIED="$work/retried"
if [ "$pushes" = true ]; then
  # Read to the end: docker fails when its reader leaves first, and `pipefail` then ends this script
  # with 255 and not a word (3 times in 60, with buildx 0.39.1).
  BUILD_STALL_RESTART_BUILDER="$(docker buildx inspect | awk '$1 == "Name:" && !n++ { print $2 }')"
  export BUILD_STALL_RESTART_BUILDER
fi

# `build <tries> <arguments...>`
build() {
  BUILD_TRIES="$1" bash "$here/build-retry.sh" "$log" docker buildx build "${@:2}"
}

# The step's log shows the build as it goes, up to the line that ends it.
ended="=== push-image ended ($$)"
mkfifo "$work/show"
tail -n +1 -f "$log" >"$work/show" 2>/dev/null &
follow=$!
awk -v ended="$ended" '$0 == ended { exit } { print; fflush() }' <"$work/show" &
shown=$!

status=0
if [ -z "${PUSH_CACHE_TO:-}" ]; then
  build 3 "${args[@]}" || status=$?
else
  build 2 "${args[@]}" || status=$?
  if [ "$status" = 124 ]; then
    ceiling=$((${BUILD_WAIT_SECONDS:-15} * 4))
    pause=$((RANDOM % (ceiling + 1)))
    echo "=== once more in ${pause}s, without the build cache" >>"$log"
    echo "stalled twice; the last try, in ${pause}s, leaves the build cache out" >>"$work/retried"
    sleep "$pause"
    status=0
    build 1 "${uncached[@]}" || status=$?
  fi
fi

printf '\n%s\n' "$ended" >>"$log"
wait "$shown" || true
kill "$follow" 2>/dev/null || true
wait "$follow" 2>/dev/null || true

# Said on the run's page, so a registry that starts doing this again is seen while the runs still pass.
if [ -s "$work/retried" ]; then
  while IFS= read -r line; do echo "::warning title=Image push tried again::${PUSH_FILE:-Dockerfile}: $line"; done <"$work/retried"
fi
if [ "$status" != 0 ]; then
  if [ "$status" = 124 ]; then
    echo "::error title=Image push::${PUSH_FILE:-Dockerfile}: the build or its push printed nothing new for its time limit on every try. The step's log shows where it stopped."
  fi
  exit "$status"
fi
if [ "$pushes" = true ]; then
  digest="$(jq -r '."containerimage.digest" // ""' "$metadata")"
  if ! [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "::error title=Image push::The build named no digest for what it pushed."
    exit 1
  fi
  echo "digest=$digest" >>"${GITHUB_OUTPUT:-/dev/stdout}"
fi
