#!/bin/bash
# The check behind .github/actions/secrets-preflight: each secret the job reads, named when it is not
# set, never printed. scripts/secrets-preflight.test.ts runs it on real inputs.
#
# PREFLIGHT_REQUIRED  names, separated by spaces or new lines: each one not set is an error, and the
#                     job fails once all are named.
# PREFLIGHT_OPTIONAL  one `NAME: reason` per line: each one not set is a notice, with its reason.
# Each name's value is read from the environment under its own name.
set -uo pipefail

valid() { [[ "$1" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; }

missing=()
checked=0
for name in ${PREFLIGHT_REQUIRED:-}; do
  if ! valid "$name"; then
    echo "::error title=Secrets preflight::'$name' is not a secret's name."
    exit 2
  fi
  checked=$((checked + 1))
  if [ -z "${!name:-}" ]; then
    echo "::error title=Secret not set::$name is not set. This job cannot run without it: set it in the repository's secrets (or the job's environment), then run the job again."
    missing+=("$name")
  fi
done

optional_missing=0
while IFS= read -r line; do
  [ -z "${line//[[:space:]]/}" ] && continue
  name="${line%%:*}"
  name="${name//[[:space:]]/}"
  reason="${line#*:}"
  reason="${reason#"${reason%%[![:space:]]*}"}"
  if ! valid "$name" || [ "$line" = "$name" ] || [ -z "$reason" ]; then
    echo "::error title=Secrets preflight::Each optional secret is 'NAME: why the job runs without it'; got '$line'."
    exit 2
  fi
  checked=$((checked + 1))
  if [ -z "${!name:-}" ]; then
    echo "::notice title=Optional secret not set::$name: $reason"
    optional_missing=$((optional_missing + 1))
  fi
done <<< "${PREFLIGHT_OPTIONAL:-}"

if [ "${#missing[@]}" -gt 0 ]; then
  echo "Not set, and required: ${missing[*]}."
  exit 1
fi
echo "Secrets checked: $checked, every required one set, $optional_missing optional one(s) not set."
