#!/usr/bin/env bash
# Runs one build with its output appended to a log, and runs it again when a registry failed it (a
# server error, its rate limit, a dropped connection) or when it stalled: no new line for
# BUILD_STALL_SECONDS (120). A line that differs only in the elapsed time BuildKit puts at its end is
# not new. A stalled try is stopped (TERM, then KILL 15 s later), and so is the builder
# BUILD_STALL_RESTART_BUILDER names, which the next build starts again with its layers.
#
# Any other failure is returned at once with the build's own status: a refusal, a broken Dockerfile.
# A last try that stalled returns 124, as a time limit does. push.sh, beside this, says why.
# scripts/registry-retry.sh is for commands that ask a registry one thing: it takes "not found" for
# "not there yet", which in a build is a mistake in the Dockerfile.
#
# Usage: build-retry.sh <log> <command> [arguments...]
# BUILD_TRIES (3); BUILD_WAIT_SECONDS (15), whose double is the ceiling of the first random wait, 60
# seconds at most (https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/);
# BUILD_STALL_POLL_SECONDS (2), how often the log is read; BUILD_RETRIED, a file each try again is
# noted in.
set -uo pipefail
if [ $# -lt 2 ]; then
  echo "Usage: build-retry.sh <log> <command> [arguments...]" >&2
  exit 2
fi
log="$1"
shift
tries="${BUILD_TRIES:-3}"
wait_seconds="${BUILD_WAIT_SECONDS:-15}"
stall_seconds="${BUILD_STALL_SECONDS:-120}"
poll_seconds="${BUILD_STALL_POLL_SECONDS:-2}"
restart_builder="${BUILD_STALL_RESTART_BUILDER:-}"

# A line about a registry request...
REQUEST='registry|/v2/|docker\.io|ghcr\.io|failed to resolve source metadata|failed to resolve reference|failed to copy|failed to fetch|failed to do request|httpReadSeeker|toomanyrequests'
# ...that a registry failed: a server error, its rate limit, or no answer.
FAILED='[: ](429|50[0-4])( [A-Z][a-zA-Z ]+)?$|[: ](429|50[0-4]) (Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)|toomanyrequests|TLS handshake timeout|i/o timeout|connection reset by peer|connection refused|broken pipe|use of closed network connection|server sent GOAWAY|unexpected EOF|: EOF$|no such host|Client\.Timeout|context deadline exceeded'

seen="$(mktemp)"
trap 'rm -f "$seen"' EXIT

# Runs one try in the background and watches its output. Sets `code`, and `stalled` to 1 when the try
# was stopped for making no progress.
run_try() {
  local start_line pid last_progress next_check lines fresh waited
  start_line=$(($(wc -l <"$log") + 0))
  : >"$seen"
  stalled=0
  code=0
  "$@" >>"$log" 2>&1 &
  pid=$!
  last_progress=$SECONDS
  next_check=$((SECONDS + poll_seconds))
  while kill -0 "$pid" 2>/dev/null; do
    # exact-wait: watches this script's own child process and its log
    sleep 0.25
    [ "$SECONDS" -ge "$next_check" ] || continue
    next_check=$((SECONDS + poll_seconds))
    lines=$(($(wc -l <"$log") + 0))
    if [ "$lines" -gt "$start_line" ]; then
      fresh="$(sed -n "$((start_line + 1)),${lines}p" "$log" |
        sed -E 's/[[:space:]]+[0-9]+(\.[0-9]+)?s[[:space:]]*$//' |
        grep -v -x -F -f "$seen" || true)"
      start_line=$lines
      if [ -n "$fresh" ]; then
        printf '%s\n' "$fresh" >>"$seen"
        last_progress=$SECONDS
      fi
    fi
    if [ $((SECONDS - last_progress)) -ge "$stall_seconds" ]; then
      stalled=1
      echo "=== no progress for ${stall_seconds}s; this try is stopped" >>"$log"
      kill -TERM "$pid" 2>/dev/null || true
      waited=0
      while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt 15 ]; do
        # exact-wait: waits for this script's own stopped child to exit
        sleep 1
        waited=$((waited + 1))
      done
      kill -KILL "$pid" 2>/dev/null || true
      if [ -n "$restart_builder" ]; then
        echo "=== the builder $restart_builder is stopped, so its dead connections end; the next build starts it again" >>"$log"
        docker buildx stop "$restart_builder" >>"$log" 2>&1 || true
      fi
      break
    fi
  done
  wait "$pid" 2>/dev/null || code=$?
}

touch "$log"
try=1
while :; do
  start=$(($(wc -c <"$log") + 1))
  run_try "$@"
  if [ "$code" = 0 ] && [ "$stalled" = 0 ]; then exit 0; fi
  if [ "$stalled" = 1 ]; then
    why="no progress for ${stall_seconds}s"
    if [ "$try" -ge "$tries" ]; then
      echo "=== $why on the last try" >>"$log"
      exit 124
    fi
  else
    failure="$(tail -c "+$start" "$log" | grep -E "$REQUEST" | grep -E "$FAILED" | tail -1 | cut -c1-240)"
    if [ -z "$failure" ] || [ "$try" -ge "$tries" ]; then exit "$code"; fi
    why="a registry failed ($failure)"
  fi
  # Full jitter: a random wait up to min(60, base x 2^try).
  ceiling=$((wait_seconds * (1 << try)))
  if [ "$ceiling" -gt 60 ]; then ceiling=60; fi
  pause=$((RANDOM % (ceiling + 1)))
  try=$((try + 1))
  echo "=== $why; trying again in ${pause}s" >>"$log"
  if [ -n "${BUILD_RETRIED:-}" ]; then echo "$why; tried again in ${pause}s" >>"$BUILD_RETRIED"; fi
  sleep "$pause"
done
