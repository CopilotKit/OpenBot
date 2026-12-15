#!/usr/bin/env bash
# Waits for another job of this same run, by its name, to finish, and fails unless it succeeded.
#
# For a job that must be approved together with the job it follows. A job's approval is asked for
# once the jobs it needs have finished, so a job that `needs:` another is approved in a review of
# its own, later. Desktop Windows signing's `sign-update` needs nothing, is approved in the same
# review as `sign`, and waits here for the installer `sign` verifies.
#
# The job is found by its name, or by its name after a caller's prefix (`windows / <name>`), as it
# is named when the workflow is called by another (release-signing.yml). Every job of that name is
# waited for.
#
# Usage: bash scripts/wait-for-job.sh <job name>
#   GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT  this run, as Actions sets them
#   WAIT_FOR_JOB_MINUTES   how long to wait (default 70)
#   WAIT_FOR_JOB_POLL      seconds between looks (default 60: each look is a request of the
#                          Actions token's hour; scripts/api-polls.ts holds a poll to a minute),
#                          plus up to half that again at random
set -euo pipefail

name="${1:?Usage: wait-for-job.sh <job name>}"
: "${GITHUB_REPOSITORY:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}"
minutes="${WAIT_FOR_JOB_MINUTES:-70}"
poll="${WAIT_FOR_JOB_POLL:-60}"
here="$(cd "$(dirname "$0")" && pwd)"
deadline=$(($(date +%s) + minutes * 60))

# gh api's --jq takes no variables, so the name goes into the filter as a JSON string.
quoted="$(jq -Rn --arg name "$name" '$name')"
filter=".jobs[] | select(.name == $quoted or (.name | endswith(\" / \" + $quoted))) | .status + \" \" + (.conclusion // \"\")"

while :; do
  # One line per job of that name: its status, then its conclusion (empty while it runs).
  states="$(bash "$here/gh.sh" api --paginate \
    "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100" \
    --jq "$filter")"
  if [ -z "$states" ]; then
    echo "::error::This run has no job named '$name'."
    exit 1
  fi
  if ! grep -qv '^completed ' <<<"$states"; then
    if grep -qv '^completed success$' <<<"$states"; then
      echo "::error::'$name' finished without succeeding: $(tr '\n' ' ' <<<"$states")"
      exit 1
    fi
    echo "'$name' succeeded."
    exit 0
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::'$name' had not finished after $minutes minutes."
    exit 1
  fi
  # Up to half a poll more at random, so the jobs waiting on GitHub's API do not ask on one beat.
  sleep "$poll"
  sleep "$((RANDOM % (poll / 2 + 1)))"
done
