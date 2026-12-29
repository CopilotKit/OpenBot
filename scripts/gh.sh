#!/usr/bin/env bash
# The GitHub CLI, tried again when GitHub's API fails for a moment and held to the Actions token's API
# quota. Every `gh` call CI makes goes through here (scripts/ci-downloads.test.ts holds every workflow,
# composite action and CI script to it): from a step as `bash scripts/gh.sh <args>`, and from
# TypeScript through GH in scripts/gh.ts.
#
# WHY. A repository's GITHUB_TOKEN has 1,000 REST requests an hour, shared by every workflow in the
# repository, and 1,000 GraphQL points (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
# In another repository that runs this one's shared CI, scheduled sweeps and per-pull-request checks
# spent it about 50 minutes into each hour (Dec 2026): from then on a required check, a deploy gate
# and the sweeps all failed with a 403 until the hour reset. Retrying a minute later, as the earlier
# retries did, cannot help against the primary limit, whose reset can be most of an hour away.
#
# THE POLICY, GitHub's own (rate-limits page above, and
# https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api):
# - REACTIVE. A 403 or 429 that names a rate limit: when the primary limit is spent (`remaining` 0,
#   read from `gh api rate_limit`, which costs nothing), wait until `reset` and a second; otherwise
#   (a secondary limit) wait at least a minute, doubling. gh shows no `retry-after` on an error, so
#   the reset is the most exact wait there is. Each wait adds a random part (up to a tenth more past
#   a reset, up to half again for a secondary limit), so the jobs one limit refused together do not
#   all ask again in the same second. Every wait is capped: GH_RATE_LIMIT_MAX_WAIT seconds
#   in all (default 900, for a check or a gate that must answer; a sweep passes 0, so it never
#   waits). Past the cap it exits 75 (EX_TEMPFAIL) with a `GitHub rate limit` warning, never a
#   failure of its own: the caller says a rate limit is infrastructure, not a red check.
# - PRE-EMPTIVE, by priority. A low-priority caller (a scheduled sweep) sets GH_RESERVE_PERCENT:
#   before each call, when fewer than that share of the token's hourly limit is left, it exits 75
#   without calling, so the checks people wait on keep the rest. Percent of the reported limit, so a
#   bigger plan scales. The count is read from `rate_limit` at most every 30 seconds per job
#   (a file in RUNNER_TEMP) and counted down by each call in between.
# - A 5xx, a 408, a request that never got an answer, or an answer whose JSON is cut short (gh's
#   "unexpected end of JSON input", or a body that opens as JSON and doesn't parse) is tried again GH_ATTEMPTS times in all (4),
#   after a random wait of up to GH_FIRST_DELAY seconds (5), doubling (full jitter). Anything else (a 404 a caller reads as "absent", a
#   401, a 422) fails at once, with gh's own status and words.
# - Each try has a time limit, GH_TRY_SECONDS: a minute (a good call takes seconds), or 10 for what
#   moves files (a release's or a run's files, a job's logs). One stopped at it counts as a request
#   that never got an answer, above. gh has no limit of its own, and a call that stalls never fails.
#   A machine with no timeout command runs without one.
# Output is held until the last try, so a half-read page never reaches the caller twice.
#
# Usage: scripts/gh.sh <gh arguments...>   (gh's own exit status, or 75 for the quota)
# GH_LIMITED_FILE, when set, gets a line for each exit 75. GH_REAL_BIN names the gh to run; unset, the `gh` on PATH.
set -uo pipefail

attempts="${GH_ATTEMPTS:-4}"
delay="${GH_FIRST_DELAY:-5}"
limited="${GH_RATE_LIMIT_DELAY:-60}"
max_wait="${GH_RATE_LIMIT_MAX_WAIT:-900}"
reserve="${GH_RESERVE_PERCENT:-}"

real="${GH_REAL_BIN:-$(command -v gh || true)}"
if [ -z "$real" ]; then
  echo "gh.sh: no gh on PATH." >&2
  exit 127
fi

# Which of the token's budgets a call spends: GraphQL for `api graphql` and the commands gh answers
# through GraphQL (pr, issue, repo, label, project), the REST core budget for the rest of the API,
# and none for what never leaves the machine.
resource=core
case "${1:-}" in
  auth | config | alias | completion | extension | help | version | --version | -h | --help | "") resource="" ;;
  pr | issue | repo | label | project) resource=graphql ;;
  search) resource=search ;;
  api)
    for arg in "${@:2}"; do
      case "$arg" in
        -*) ;;
        graphql)
          resource=graphql
          break
          ;;
        *) break ;;
      esac
    done
    ;;
esac
if [ -z "$resource" ]; then exec "$real" "$@"; fi

case " $* " in
  *" release list "* | *" release view "* | *" release edit "*) usual=60 ;;
  # Any other release command may move files.
  *" release "* | *" run download "* | *"/zip "* | *"/logs "*) usual=600 ;;
  *) usual=60 ;;
esac
try_seconds="${GH_TRY_SECONDS:-$usual}"

# One try, stopped after $try_seconds (0: never) with everything it started. The same lines in
# scripts/gh.sh and scripts/retry.sh, held to each other by scripts/ci-downloads.test.ts: a job that checks
# out only one of them still has them.
stopper=()
for each in timeout gtimeout; do
  # Asked, not looked up: Windows has a timeout of its own that only waits.
  if "$each" --kill-after=1s 5s true >/dev/null 2>&1; then
    stopper=("$each" --kill-after=10s)
    break
  fi
done
running=""
took=0
trap '[ -z "$running" ] || kill -TERM "$running" 2>/dev/null; exit 143' TERM
trap '[ -z "$running" ] || kill -TERM "$running" 2>/dev/null; exit 130' INT
one_try() {
  if [ "${#stopper[@]}" = 0 ] || [ "$try_seconds" = 0 ]; then
    "$@"
    return
  fi
  local began=$SECONDS
  # In the background and waited for, so a signal to this script reaches the command at once.
  "${stopper[@]}" "${try_seconds}s" "$@" <&0 &
  running=$!
  wait "$running"
  local ended=$?
  running=""
  took=$((SECONDS - began))
  return "$ended"
}
# Whether that try ended at its limit (124, or 137 when it had to be killed), and not by a command's
# own 124 or something else's kill, which came sooner.
at_limit() {
  [ "${#stopper[@]}" != 0 ] && [ "$try_seconds" != 0 ] && ((took + 1 >= try_seconds)) &&
    { [ "$1" = 124 ] || [ "$1" = 137 ]; }
}
# (one try ends)

# The token's count for this budget: "<remaining> <limit> <reset>", from a file kept per job and per
# token, read again from GitHub when older than 30 seconds (or `fresh`). Empty when unreadable.
key="$(printf '%s' "${GH_TOKEN:-}${GITHUB_TOKEN:-}" | cksum | cut -d' ' -f1)"
cache="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/gh-rate-limit-$key-$resource"
quota() {
  local at remaining limit reset now
  now="$(date +%s)"
  if [ "${1:-}" != fresh ] && [ -f "$cache" ] && read -r at remaining limit reset <"$cache" 2>/dev/null &&
    [ -n "${reset:-}" ] && ((now - at < 30)); then
    echo "$remaining $limit $reset"
    return 0
  fi
  local read_out
  read_out="$(one_try "$real" api rate_limit --jq ".resources.$resource | \"\(.remaining) \(.limit) \(.reset)\"" 2>/dev/null)" || return 1
  read -r remaining limit reset <<<"$read_out"
  [[ "${remaining:-}" =~ ^[0-9]+$ && "${limit:-}" =~ ^[0-9]+$ && "${reset:-}" =~ ^[0-9]+$ ]] || return 1
  echo "$now $remaining $limit $reset" >"$cache" 2>/dev/null || true
  echo "$remaining $limit $reset"
}
# One call made since the count was read.
spent() {
  local at remaining limit reset
  if [ -f "$cache" ] && read -r at remaining limit reset <"$cache" 2>/dev/null && [ -n "${reset:-}" ]; then
    echo "$at $((remaining > 0 ? remaining - 1 : 0)) $limit $reset" >"$cache" 2>/dev/null || true
  fi
}
# The warning, and (GH_LIMITED_FILE) the reason appended to a file, so a caller whose own code
# swallows a failed call (a shared script that warns and ends green) still learns it was the quota.
say_limited() {
  echo "::warning title=GitHub rate limit::gh $1 (the $resource budget): $2" >&2
  if [ -n "${GH_LIMITED_FILE:-}" ]; then echo "gh $1: $2" >>"$GH_LIMITED_FILE" 2>/dev/null || true; fi
}

if [[ "$reserve" =~ ^[0-9]+$ ]] && ((reserve > 0)); then
  if counted="$(quota)"; then
    read -r remaining limit reset <<<"$counted"
    if ((remaining * 100 < reserve * limit)); then
      say_limited "${1:-}" "$remaining of $limit requests left this hour, under the $reserve% kept for the checks people wait on, so this low-priority call is not made. It resets at $(date -u -d "@$reset" +%H:%M:%SZ 2>/dev/null || echo "$reset")."
      exit 75
    fi
  fi
fi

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

# A blip: gh's words when GitHub's API failed for a moment. scripts/gh.ts, and the steps that cannot
# run this script, keep copies of exactly these words (scripts/ci-downloads.test.ts).
# An answer cut short is one too: GitHub's server closed the connection before the body ended, and
# gh, reading it as JSON (always for `api graphql`, and for --jq), says "unexpected end of JSON
# input", or "invalid character ... looking for beginning of value" for a proxy's HTML page. GitHub's
# status page on such a cut (GraphQL, 26 Jul 2026): "Requests that failed generally succeeded when
# retried". A Guards sweep that shares these rules died on the first of those words, unretried, on
# 17 Dec 2026.
transient() {
  grep -qiE 'HTTP (5[0-9][0-9]|408|429)|rate limit|abuse detection|error connecting to|connection (reset|refused)|i/o timeout|TLS handshake timeout|no such host|unexpected EOF|unexpected end of JSON input|looking for beginning of value|context deadline exceeded|timed out|server error' "$err"
}
# Whether a call gh answered without an error printed a body that opens as JSON and is cut short.
# gh passes a REST body through as it came, so this is the one place that can see it. Only for
# `gh api` with no --jq, --template or --include (gh parses those itself, or prints headers first),
# no Accept header asking for something other than JSON, and jq on the machine (every runner has it).
cut_short() {
  [ "${1:-}" = api ] && command -v jq >/dev/null 2>&1 || return 1
  local arg previous=""
  for arg in "$@"; do
    case "$arg" in
      --jq | --jq=* | -q | --template | --template=* | -t | --include | -i | --silent) return 1 ;;
    esac
    if [ "$previous" = -H ] || [ "$previous" = --header ]; then
      if [[ "$arg" =~ ^[Aa]ccept: ]] && [[ "$arg" != *json* ]]; then return 1; fi
    fi
    previous="$arg"
  done
  case "$(LC_ALL=C tr -d ' \t\r\n' <"$out" | head -c 1)" in
    "{" | "[") ;;
    *) return 1 ;;
  esac
  ! jq empty <"$out" >/dev/null 2>&1
}
# Of those, a rate limit, checked first: it is waited out, not tried again a few seconds later.
rate_limited() { grep -qiE 'rate limit|HTTP 429|abuse detection' "$err"; }
finish() {
  cat "$out"
  cat "$err" >&2
  exit "$1"
}

waited=0
secondary="$limited"
for ((attempt = 1; ; attempt++)); do
  if [ -n "$held" ]; then one_try "$real" "$@" <"$held" >"$out" 2>"$err"; else one_try "$real" "$@" >"$out" 2>"$err"; fi
  status=$?
  if at_limit "$status"; then echo "gh $1: timed out, no answer in ${try_seconds} s" >>"$err"; fi
  spent
  if [ "$status" = 0 ] && cut_short "$@"; then
    echo "gh $1: GitHub's answer ended before its JSON did (unexpected end of JSON input), $(wc -c <"$out" | tr -d ' ') bytes, ending: $(tail -c 80 "$out" | tr '\n' ' ')" >>"$err"
    status=1
  fi
  [ "$status" = 0 ] && finish 0
  if rate_limited; then
    wait=""
    # A caller that never waits (a sweep, or one that reads the headers itself) needs no reset.
    if ((max_wait == 0)); then
      say_limited "${1:-}" "GitHub's rate limit ($(head -c 200 "$err" | tr '\n' ' ')); this caller does not wait for it."
      cat "$out"
      cat "$err" >&2
      exit 75
    fi
    # A secondary limit says so, and GitHub asks for at least a minute's wait: no count to read.
    if ! grep -qi 'secondary rate limit' "$err" && counted="$(quota fresh)"; then
      read -r remaining limit reset <<<"$counted"
      if [ "$remaining" = 0 ]; then
        wait=$((reset - $(date +%s) + 1))
        ((wait < 1)) && wait=1
        # Up to a tenth more: every job on the token comes back at the same reset.
        spread=$((wait / 10 + 1))
        why="the token's $limit requests this hour are spent; it resets in ${wait}s"
      fi
    fi
    if [ -z "$wait" ]; then
      wait="$secondary"
      secondary=$((secondary * 2))
      # Up to half as long again: every job the limit refused at once would ask again at once.
      spread=$((wait / 2 + 1))
      why="a secondary rate limit; GitHub asks for at least a minute's wait"
    fi
    # Never less than GitHub asks, plus a random part. The cap is judged on what GitHub asks, as
    # before, and the random part never takes the wait past it.
    least="$wait"
    wait=$((least + RANDOM % spread))
    if ((attempt >= attempts || waited + least > max_wait)); then
      say_limited "${1:-}" "$why, past this call's wait of at most ${max_wait}s (waited ${waited}s). Not a failure of the change under test: try again after the reset."
      cat "$out"
      cat "$err" >&2
      exit 75
    fi
    ((waited + wait > max_wait)) && wait=$((max_wait - waited))
    echo "gh $1: $why. Waiting ${wait}s, then trying again (try $attempt of $attempts)." >&2
    sleep "$wait"
    waited=$((waited + wait))
    continue
  fi
  if ! transient || ((attempt >= attempts)); then finish "$status"; fi
  # Full jitter (AWS Builders' Library): a random wait up to the doubling ceiling.
  pause=$((RANDOM % (delay + 1)))
  echo "gh $1 failed for a moment (try $attempt of $attempts): $(head -c 300 "$err" | tr '\n' ' '). Trying again in ${pause}s." >&2
  sleep "$pause"
  delay=$((delay * 2))
done
