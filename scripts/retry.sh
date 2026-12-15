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
set -uo pipefail
if [ "$#" = 0 ]; then
  echo "Name the command to run." >&2
  exit 2
fi
attempts="${RETRY_ATTEMPTS:-5}"
delay="${RETRY_FIRST_DELAY:-2}"
status=0
for ((attempt = 1; attempt <= attempts; attempt++)); do
  "$@"
  status=$?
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
