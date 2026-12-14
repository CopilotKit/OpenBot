#!/usr/bin/env bash
# zizmor over this repository's workflows (.github/workflows/security_zizmor.yml): fails on every
# finding, and never on a refusal or a blip of GitHub's API.
#
# zizmor's known-vulnerable-actions audit asks api.github.com/advisories about each action. When
# GitHub answers 403 Forbidden, zizmor stops with "fatal: no audit was performed" (exit 1): nothing
# was found, and the check goes red on the API. zizmor tries a GET again itself on a server error, a
# timeout or a 429, three times (crates/zizmor/src/http.rs), but not on a 403, which is how GitHub
# answers a secondary rate limit: "wait at least one minute before retrying"
# (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
#
# zizmor's exit codes (https://docs.zizmor.sh/usage/#exit-codes): 0 nothing found, 1 an error, 2 bad
# arguments, 3 no inputs, 11 to 14 findings (by the highest severity). So:
# - a finding fails at once, with zizmor's own code;
# - an error from GitHub's API (a 403, a 429, a 5xx, a timeout, a failed lookup) is tried again,
#   ZIZMOR_ATTEMPTS times in all (2), ZIZMOR_FIRST_DELAY seconds later (60), doubling, plus a random
#   part of up to half that again;
# - when the API still refuses, every audit that needs no API runs (`--no-online-audits`) and fails
#   on any finding, and the run warns that the online audits did not run; the next run (every push
#   to main, every pull request that touches a workflow, and the daily zizmor-advisories.yml) asks
#   GitHub again;
# - any other error fails, a 401 too: a token that is not accepted is this workflow's to fix.
#
# Usage: scripts/zizmor.sh <zizmor arguments...>   (ZIZMOR names the executable; default `zizmor`;
# ZIZMOR_FELL_BACK, when set, names a file made when the offline audits ran in the online ones' place,
# so scripts/zizmor-online.sh never counts that run's lines as audited online)
set -uo pipefail
zizmor="${ZIZMOR:-zizmor}"
attempts="${ZIZMOR_ATTEMPTS:-2}"
delay="${ZIZMOR_FIRST_DELAY:-60}"
said="$(mktemp)"
trap 'rm -f "$said"' EXIT

# zizmor's words when a request to GitHub failed, as opposed to an audit that found something.
api_failed() {
  grep -q "while accessing GitHub API" "$said" &&
    ! grep -q "401 Unauthorized" "$said"
}

for ((attempt = 1; attempt <= attempts; attempt++)); do
  "$zizmor" "$@" 2>&1 | tee "$said"
  code="${PIPESTATUS[0]}"
  [ "$code" = 1 ] && api_failed || exit "$code"
  if ((attempt < attempts)); then
    # At least the minute GitHub asks for, and up to half as long again at random, so the runs one
    # refusal stopped together do not ask again together.
    pause=$((delay + RANDOM % (delay / 2 + 1)))
    echo "::warning::GitHub's API refused zizmor's online audits (try $attempt of $attempts). Trying again in ${pause}s." >&2
    sleep "$pause"
    delay=$((delay * 2))
  fi
done

echo "::warning::GitHub's API refused zizmor's online audits $attempts times in a row, so the audits that ask GitHub (known-vulnerable-actions among them) did not run here. Every other audit runs now and fails on any finding; the next run asks GitHub again." >&2
if [ -n "${ZIZMOR_FELL_BACK:-}" ]; then : > "$ZIZMOR_FELL_BACK"; fi
"$zizmor" --no-online-audits "$@"
