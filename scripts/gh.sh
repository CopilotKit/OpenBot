#!/usr/bin/env bash
# The GitHub CLI, tried again when GitHub's API fails for a moment: every `gh` call CI makes to the
# API goes through here (scripts/ci-downloads.test.ts holds every workflow and CI script to it), as
# `bash scripts/gh.sh api ...` from a step and through GH (scripts/gh.ts) from TypeScript.
#
# gh itself tries nothing again. GitHub's own guidance: on a 5xx or a connection failure, try again
# later; on a secondary rate limit (a 403 or a 429), wait for `retry-after`, else until
# `x-ratelimit-reset`, else "at least one minute"
# (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). Octokit's
# retry plugin, which actions/github-script uses, tries again on everything but a 4xx it cannot
# change (400, 401, 403, 404, 410, 422, 451), and its throttling plugin waits out a rate limit
# (https://github.com/octokit/plugin-retry.js, https://github.com/octokit/plugin-throttling.js).
# The same here:
# - a 5xx, a 408, a 429, a rate-limit 403, or a request that never got an answer is tried again,
#   GH_ATTEMPTS times in all (4), GH_FIRST_DELAY seconds later (5), doubling, and a rate limit
#   waits at least GH_RATE_LIMIT_DELAY (60);
# - anything else (a 404 a caller reads as "absent", a 401, a 422) fails at once, as gh's own.
# Output is held until the last try, so a half-read page never reaches the caller twice.
#
# Usage: scripts/gh.sh <gh arguments...>   (exits with gh's own status after the last try)
set -uo pipefail
attempts="${GH_ATTEMPTS:-4}"
delay="${GH_FIRST_DELAY:-5}"
limited="${GH_RATE_LIMIT_DELAY:-60}"
out="$(mktemp)"
err="$(mktemp)"
held=""
trap 'rm -f "$out" "$err" "${held:-}"' EXIT
# A call that reads its body from stdin (`--input -`, `--body-file -`, `-F x=@-`) gets the same body
# on every try. Any other call leaves stdin alone: a `while read` loop around it keeps its lines.
for arg in "$@"; do
  if [ "$arg" = - ] || [[ "$arg" == *=@- ]]; then
    held="$(mktemp)"
    cat >"$held"
    break
  fi
done

transient() {
  grep -qiE 'HTTP (5[0-9][0-9]|408|429)|rate limit|abuse detection|error connecting to|connection (reset|refused)|i/o timeout|TLS handshake timeout|no such host|unexpected EOF|context deadline exceeded|timed out|server error' "$err"
}

for ((attempt = 1; attempt <= attempts; attempt++)); do
  if [ -n "$held" ]; then gh "$@" <"$held" >"$out" 2>"$err"; else gh "$@" >"$out" 2>"$err"; fi
  status=$?
  if [ "$status" = 0 ] || ! transient || ((attempt == attempts)); then
    cat "$out"
    cat "$err" >&2
    exit "$status"
  fi
  wait="$delay"
  if grep -qi 'rate limit' "$err" && ((wait < limited)); then wait="$limited"; fi
  echo "gh $1 failed for a moment (try $attempt of $attempts): $(head -c 300 "$err" | tr '\n' ' '). Trying again in ${wait}s." >&2
  sleep "$wait"
  delay=$((delay * 2))
done
