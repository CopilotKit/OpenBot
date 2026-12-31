#!/usr/bin/env bash
# Runs one registry command, and runs it again while the registry answers that something it already
# accepted is not there yet, or that it is busy. Any other failure fails at once, with the command's
# own exit status.
#
# FOUND ON MAIN, 12 Dec 2026 (Commit images, run 48942081875, job "images / reuse"). The ag2 and agno
# tags were written by `imagetools create`, and the read-back 0.1 s later said "not found". ghcr.io
# does not promise that what it accepted can be read at once: the same read a few seconds later
# answers. Teams that publish to ghcr.io wrap their registry calls
# the same way, retrying "not found" and 5xx with backoff (posit-dev/images-shared#591), since
# go-containerregistry, which crane and cosign build on, retries a 5xx but not a 404.
#
# IT CAN TAKE MINUTES. 31 Dec 2026 (Commit images, run 52999642102): an image pushed by digest at
# 16:31:36 was "not found" by that digest at 16:34:02, 146 s later, and answered 4 s after that. Tags
# were "not found" for the whole 30 s this script then waited, thirteen at once. Reading by digest
# instead of by tag is no way round it. Nor is it one moment when a name appears: five minutes after the
# push, the same request was answered 200, 404 and 200 again within a second, as if some of the
# registry's servers had it and some did not. So each try is a new chance, and it keeps asking, 15 s
# apart at most, for REGISTRY_RETRY_WINDOW_SECONDS of waiting (240), which leaves room in the jobs that
# call it (scripts/registry-retry.test.ts holds them to it).
#
# What counts as "not there yet": not found, manifest/blob/name unknown, a 404, a rate limit (429, or
# the registry API's own TOOMANYREQUESTS, which Docker prints in lower case), and the 5xx and
# connection errors a registry gives while it is catching up. Matched without regard to case.
#
# EACH TRY HAS A TIME LIMIT (REGISTRY_RETRY_TRY_SECONDS, 120), and one stopped at it is tried again, three
# such tries in all: ghcr.io can stop answering without an error (26 Dec 2026, a push that said nothing
# for 14 minutes). A join or a read-back takes seconds. An image's build and push goes through
# .github/actions/push-image.
#
# Usage: scripts/registry-retry.sh <command> [arguments...]
# The first try is made at once, and a registry that answers it costs nothing more. After that, a random
# 1-2, 2-4 and 4-8 seconds between tries, then 7-15, until the window is used up. Only the command's
# standard output of the try that worked reaches standard output, so
# `$(scripts/registry-retry.sh ... inspect)` reads one answer.
set -uo pipefail
if [ "$#" = 0 ]; then
  echo "Name the registry command to run." >&2
  exit 2
fi
window="${REGISTRY_RETRY_WINDOW_SECONDS:-240}"
delay=2
longest=15
waited=0
try_seconds="${REGISTRY_RETRY_TRY_SECONDS:-120}"
hung=0
# GNU timeout where there is one (every Linux runner); a Mac without coreutils runs without a limit.
limit=()
if command -v timeout >/dev/null 2>&1; then
  limit=(timeout --kill-after=10s "${try_seconds}s")
fi
said="$(mktemp)"
out="$(mktemp)"
trap 'rm -f "$said" "$out"' EXIT

# Digests are hex, so a status code is only matched where no hex digit touches it.
transient='not found|manifest unknown|MANIFEST_UNKNOWN|BLOB_UNKNOWN|NAME_UNKNOWN|Too Many Requests|toomanyrequests|(^|[^0-9a-fA-F])(404|429|500|502|503|504)([^0-9a-fA-F]|$)|connection reset|i/o timeout|TLS handshake timeout|unexpected EOF'

status=0
for ((attempt = 1; ; attempt++)); do
  ${limit[@]+"${limit[@]}"} "$@" >"$out" 2>"$said"
  status=$?
  cat "$said" >&2
  if [ "$status" = 0 ]; then
    cat "$out"
    exit 0
  fi
  if [ "$status" = 124 ] || [ "$status" = 137 ]; then
    hung=$((hung + 1))
    echo "stopped at its time limit, with no answer" >"$said"
    if ((hung >= 3)); then
      echo "::error::The registry stopped answering, $hung tries: $*" >&2
      exit "$status"
    fi
  elif ! grep -q -i -E "$transient" "$said"; then
    cat "$out"
    exit "$status"
  fi
  if ((waited >= window)); then break; fi
  # Equal jitter: between half the doubling ceiling and all of it, drawn at random. Never nothing,
  # since the registry needs a moment to catch up, and never the same beat for every job it refused.
  # The last wait ends with the window, so the last try comes at its very end.
  pause=$((delay / 2 + RANDOM % (delay - delay / 2 + 1)))
  if ((pause > window - waited)); then pause=$((window - waited)); fi
  echo "The registry has not caught up (try $attempt, ${waited}s of ${window}s waited): $(tr '\n' ' ' <"$said" | sed 's/ *$//'). Trying again in ${pause}s." >&2
  sleep "$pause"
  waited=$((waited + pause))
  delay=$((delay * 2))
  if ((delay > longest)); then delay=$longest; fi
done
echo "::error::Still not in the registry after $attempt tries over ${waited}s: $*" >&2
exit "$status"
