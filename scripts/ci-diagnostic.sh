#!/usr/bin/env bash
# A diagnostic step's command: one that reports on a run (its samples, timings, summaries, evidence,
# or a check that something it uploaded can be read back) and is not itself a test or a build. It
# never fails the job: when the command fails, the step warns (an `::warning` annotation and a line
# in the job's summary) and exits 0, and every `::error` the command printed is shown as a warning.
#
#   ci-diagnostic.sh [--tries N] [--within SECONDS] <what> -- <command> [args...]
#   ci-diagnostic.sh --warn <what> <message>
#
# --tries N retries a command that reads back something the run has just written (an artifact, the
# run's jobs): GitHub's artifact service answers such a read with a 404 for a short while after the
# write (FOUND ON CI 2026-12-10: "GetSignedArtifactURL ... (404) Not Found: artifact not found" for
# an artifact the run had just listed). Waits 2, 4, 8, 16 s between tries, and starts no try after
# --within seconds (default 60).
#
# The step that runs this also has `continue-on-error: true` and `CI_STEP: diagnostic` in its env, so
# nothing else in it can fail the job either (scripts/ci-diagnostic-steps.test.ts holds every workflow
# and action to that).
set -uo pipefail

warn() {
  local what=$1 message=$2
  echo "::warning title=${what} (diagnostic)::${message} The run's tests and builds are not affected."
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "- Diagnostic warning, ${what}: ${message}" >> "$GITHUB_STEP_SUMMARY"
  fi
}

if [ "${1:-}" = --warn ]; then
  [ $# -eq 3 ] || { echo "usage: ci-diagnostic.sh --warn <what> <message>" >&2; exit 0; }
  warn "$2" "$3"
  exit 0
fi

tries=1
within=60
while [ $# -gt 0 ]; do
  case "$1" in
    --tries) tries=$2; shift 2 ;;
    --within) within=$2; shift 2 ;;
    *) break ;;
  esac
done
if [ $# -lt 3 ] || [ "$2" != -- ]; then
  echo "usage: ci-diagnostic.sh [--tries N] [--within SECONDS] <what> -- <command> [args...]" >&2
  warn "${1:-diagnostic step}" "ci-diagnostic.sh was called without a command."
  exit 0
fi
what=$1
shift 2

started=$SECONDS
wait=2
try=1
while :; do
  # The command's output as it comes, its errors shown as warnings: a diagnostic's failure is not the run's.
  "$@" 2>&1 | awk '{ sub(/^::error/, "::warning"); print; fflush() }'
  status=${PIPESTATUS[0]}
  if [ "$status" -eq 0 ]; then
    [ "$try" -gt 1 ] && echo "${what}: succeeded on try ${try} of ${tries}."
    exit 0
  fi
  elapsed=$((SECONDS - started))
  if [ "$try" -ge "$tries" ] || [ $((elapsed + wait)) -gt "$within" ]; then
    warn "$what" "Did not succeed after ${try} of ${tries} tries in ${elapsed} s (last exit ${status})."
    exit 0
  fi
  # Equal jitter: between half the doubling ceiling and all of it, at random. What it reads (an
  # artifact just uploaded) needs a moment, and every job of the run must not ask again at once.
  pause=$((wait / 2 + RANDOM % (wait - wait / 2 + 1)))
  echo "${what}: try ${try} of ${tries} failed (exit ${status}); trying again in ${pause} s."
  sleep "$pause"
  try=$((try + 1))
  wait=$((wait * 2))
done
