#!/usr/bin/env bash
# Before .github/actions/attest signs anything: the failures that trying again cannot fix, so they
# fail at once instead of after the action's back-off. The same checks actions/attest makes before it
# signs (src/subject.ts and its OIDC token request, at v4.2.2):
# - the job can ask for an OIDC token (`id-token: write`), which Fulcio's certificate needs;
# - exactly one of subject-path and subject-digest;
# - a digest is sha256:<64 hex digits>, and comes with subject-name;
# - a path names at least one file (one glob a line).
#
# Env: SUBJECT_NAME, SUBJECT_DIGEST, SUBJECT_PATH (the action's inputs), and the runner's
# ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN.
set -uo pipefail
problems=()
if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
  problems+=("The job cannot ask for an OIDC token, which signing needs: give it \`permissions: id-token: write\`.")
fi
name="${SUBJECT_NAME:-}"
digest="${SUBJECT_DIGEST:-}"
paths="${SUBJECT_PATH:-}"
if [ -n "$digest" ] && [ -n "$paths" ]; then
  problems+=("Give subject-digest or subject-path, not both.")
elif [ -n "$digest" ]; then
  if ! [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    problems+=("subject-digest '$digest' is not sha256:<64 hex digits>.")
  fi
  if [ -z "$name" ]; then
    problems+=("subject-digest needs subject-name.")
  fi
elif [ -n "$paths" ]; then
  shopt -s nullglob
  found=0
  while IFS= read -r pattern; do
    pattern="${pattern#"${pattern%%[![:space:]]*}"}"
    pattern="${pattern%"${pattern##*[![:space:]]}"}"
    [ -z "$pattern" ] && continue
    # Unquoted on purpose: the pattern is a glob, as the action's @actions/glob reads it.
    # shellcheck disable=SC2206
    matches=($pattern)
    for match in "${matches[@]}"; do
      if [ -f "$match" ]; then found=1; fi
    done
  done <<<"$paths"
  if [ "$found" = 0 ]; then
    problems+=("subject-path names no file: $(tr '\n' ' ' <<<"$paths")")
  fi
else
  problems+=("Give subject-digest or subject-path.")
fi
if [ "${#problems[@]}" -gt 0 ]; then
  for problem in "${problems[@]}"; do
    echo "::error::$problem Trying again cannot fix this, so nothing was signed."
  done
  exit 1
fi
echo "Ready to sign."
