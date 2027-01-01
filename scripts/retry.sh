#!/usr/bin/env bash
# Runs one command that reaches outside the runner (gh release download, gh release list, git fetch),
# and runs it again when it fails, a bounded number of times. After the last try it fails with the
# command's own exit status, so a release or publish step still fails hard.
#
# A download in CI failed to connect once on 10 Dec 2026 and turned a main branch red. Nothing CI
# fetches from outside is guaranteed to answer the first time; every such fetch goes through a
# bounded retry (scripts/ci-downloads.test.ts holds every workflow and CI script to it). curl has its
# own flags for this and uses them instead; this is for the commands that have none.
#
# Usage: scripts/retry.sh <command> [arguments...]
# RETRY_ATTEMPTS (default 5) and RETRY_FIRST_DELAY (default 2 seconds, doubling) change the tries:
# a random wait of up to 2, 4, 8 and 16 seconds between them.
#
# A command that writes a file must be safe to run again over a half-written one (for
# `gh release download`, pass --clobber).
#
# EACH TRY HAS A TIME LIMIT, and one stopped at it is tried again like any other failure.
# 28 Dec 2026: a step that lists the releases and fetches their tags, usually 10 s, sat silent for 4 min 27 s
# and used up its job's 5 minutes. A call that stalls never fails, so nothing tried it again.
# The same day a git fetch sat until its step's 3 minutes were up. So (RETRY_TRY_SECONDS changes it):
# a minute for a list, a chart or a shallow git read, whose whole step took 40 s at the most; 2 for
# anything else, as scripts/registry-retry.sh has; 10 for what moves a lot: a release's files, Docker's
# images, a repository's whole history. A step too short for that and a second try sets its own. A command that
# brings its own `timeout` keeps that one. A machine with no timeout command runs without a limit.
set -uo pipefail
if [ "$#" = 0 ]; then
  echo "Name the command to run." >&2
  exit 2
fi
attempts="${RETRY_ATTEMPTS:-5}"
delay="${RETRY_FIRST_DELAY:-2}"
case " $* " in
  *" release download "* | *" docker "*" pull "* | *" --unshallow "*) usual=600 ;;
  *" --depth"* | *" git ls-remote "* | *" release list "* | *" helm "*) usual=60 ;;
  *" git clone "* | *" git submodule update "*) usual=600 ;;
  *) usual=120 ;;
esac
case "$1" in timeout | gtimeout) usual=0 ;; esac
try_seconds="${RETRY_TRY_SECONDS:-$usual}"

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

status=0
for ((attempt = 1; attempt <= attempts; attempt++)); do
  one_try "$@"
  status=$?
  if at_limit "$status"; then echo "Stopped at its limit of ${try_seconds} s, with no answer: $*" >&2; fi
  if [ "$status" = 0 ]; then
    exit 0
  fi
  if ((attempt < attempts)); then
    # Full jitter (AWS Builders' Library): a random wait up to the doubling ceiling, so the jobs one
    # outage failed together do not all try again together.
    pause=$((RANDOM % (delay + 1)))
    echo "Failed with status $status (try $attempt of $attempts): $*. Trying again in ${pause}s." >&2
    sleep "$pause"
    delay=$((delay * 2))
  fi
done
echo "::error::Failed $attempts times in a row (last status $status): $*" >&2
exit "$status"
