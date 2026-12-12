#!/usr/bin/env bash
# Before .github/actions/attest signs anything: the failures that trying again cannot fix, so they
# fail at once instead of after the action's back-off. The same checks actions/attest makes before it
# signs (src/subject.ts and its OIDC token request, at v4.2.2):
# - the job can ask for an OIDC token (`id-token: write`), which Fulcio's certificate needs;
# - exactly one of subject-path, subject-digest and subject-checksums;
# - a digest is sha256:<64 hex digits>, and comes with subject-name;
# - a path names at least one file (one glob a line);
# - a checksums file is there, each line `<64 hex digits>  <name>`;
# - a predicate of our own comes as a type and a file, both or neither.
#
# Env: SUBJECT_NAME, SUBJECT_DIGEST, SUBJECT_PATH, SUBJECT_CHECKSUMS, PREDICATE_TYPE, PREDICATE_PATH
# (the action's inputs), and the runner's
# ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN.
set -uo pipefail
problems=()
if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
  problems+=("The job cannot ask for an OIDC token, which signing needs: give it \`permissions: id-token: write\`.")
fi
name="${SUBJECT_NAME:-}"
digest="${SUBJECT_DIGEST:-}"
paths="${SUBJECT_PATH:-}"
checksums="${SUBJECT_CHECKSUMS:-}"
predicate_type="${PREDICATE_TYPE:-}"
predicate_path="${PREDICATE_PATH:-}"
given=0
for subject in "$digest" "$paths" "$checksums"; do
  if [ -n "$subject" ]; then given=$((given + 1)); fi
done
if [ -n "$predicate_type" ] && { [ -z "$predicate_path" ] || ! [ -f "$predicate_path" ]; }; then
  problems+=("predicate-type needs predicate-path naming a file: '$predicate_path'.")
elif [ -z "$predicate_type" ] && [ -n "$predicate_path" ]; then
  problems+=("predicate-path needs predicate-type.")
fi
if [ "$given" -gt 1 ]; then
  problems+=("Give one of subject-digest, subject-path and subject-checksums, not more.")
elif [ -n "$checksums" ]; then
  if ! [ -s "$checksums" ]; then
    problems+=("subject-checksums '$checksums' names no file, or an empty one.")
  elif grep -qvE '^[0-9a-f]{64}  [^ ]+$' "$checksums"; then
    problems+=("subject-checksums '$checksums' has a line that is not '<64 hex digits>  <name>'.")
  fi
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
  problems+=("Give subject-digest, subject-path or subject-checksums.")
fi
if [ "${#problems[@]}" -gt 0 ]; then
  for problem in "${problems[@]}"; do
    echo "::error::$problem Trying again cannot fix this, so nothing was signed."
  done
  exit 1
fi
echo "Ready to sign."
