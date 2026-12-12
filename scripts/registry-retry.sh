#!/usr/bin/env bash
# Runs one registry command, and runs it again while the registry answers that something it already
# accepted is not there yet, or that it is busy. Any other failure fails at once, with the command's
# own exit status.
#
# FOUND ON MAIN, 12 Dec 2026 (Commit images, run 48942081875, job "images / reuse"). The ag2 and agno
# tags were written by `imagetools create`, and the read-back 0.1 s later said "not found". ghcr.io
# does not promise that what it accepted can be read at once: the same read a few seconds later
# answers. The backend's pipeline met the same thing on 10 Dec and has the same rule
# (openbot-backend scripts/registry-retry.sh). Teams that publish to ghcr.io wrap their registry calls
# the same way, retrying "not found" and 5xx with backoff (posit-dev/images-shared#591), since
# go-containerregistry, which crane and cosign build on, retries a 5xx but not a 404.
#
# What counts as "not there yet": not found, manifest/blob/name unknown, a 404, a rate limit (429, or
# the registry API's own TOOMANYREQUESTS, which Docker prints in lower case), and the 5xx and
# connection errors a registry gives while it is catching up. Matched without regard to case.
#
# Usage: scripts/registry-retry.sh <command> [arguments...]
# REGISTRY_RETRY_ATTEMPTS (default 5) and REGISTRY_RETRY_FIRST_DELAY (default 2, doubling) change the
# tries: 2, 4, 8 and 16 seconds between them, about 30 seconds in all. Only the command's standard
# output of the try that worked reaches standard output, so `$(scripts/registry-retry.sh ... inspect)`
# reads one answer.
set -uo pipefail
if [ "$#" = 0 ]; then
  echo "Name the registry command to run." >&2
  exit 2
fi
attempts="${REGISTRY_RETRY_ATTEMPTS:-5}"
delay="${REGISTRY_RETRY_FIRST_DELAY:-2}"
said="$(mktemp)"
out="$(mktemp)"
trap 'rm -f "$said" "$out"' EXIT

# Digests are hex, so a status code is only matched where no hex digit touches it.
transient='not found|manifest unknown|MANIFEST_UNKNOWN|BLOB_UNKNOWN|NAME_UNKNOWN|Too Many Requests|toomanyrequests|(^|[^0-9a-fA-F])(404|429|500|502|503|504)([^0-9a-fA-F]|$)|connection reset|i/o timeout|TLS handshake timeout|unexpected EOF'

status=0
for ((attempt = 1; attempt <= attempts; attempt++)); do
  "$@" >"$out" 2>"$said"
  status=$?
  cat "$said" >&2
  if [ "$status" = 0 ]; then
    cat "$out"
    exit 0
  fi
  if ! grep -q -i -E "$transient" "$said"; then
    cat "$out"
    exit "$status"
  fi
  if ((attempt < attempts)); then
    echo "The registry has not caught up (try $attempt of $attempts): $(tr '\n' ' ' <"$said" | sed 's/ *$//'). Trying again in ${delay}s." >&2
    sleep "$delay"
    delay=$((delay * 2))
  fi
done
echo "::error::Still not in the registry after $attempts tries: $*" >&2
exit "$status"
