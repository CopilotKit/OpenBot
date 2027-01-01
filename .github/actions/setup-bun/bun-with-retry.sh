#!/bin/bash
# The `bun` every CI step runs: setup-bun puts it on the PATH ahead of the real one (bun.sh link). An
# install that fails on a broken download runs again, twice at most. Anything else is the real bun.
#
# FOUND ON CI, 1 Jan 2027: one tarball arrived cut short, `bun install` ended "Fail extracting
# tarball from @mastra/core", and the run was red before a test ran. Bun asks again for a request that
# fails (a dropped connection, a 5xx: BUN_CONFIG_HTTP_RETRY_COUNT), and never for a download that
# ended normally with the wrong bytes: that is final (https://github.com/oven-sh/bun/pull/40063). npm
# and pnpm fetch such a package again. Bun keeps nothing of it in its cache, so the next install
# fetches that package again and takes the rest from the cache.
#
# Only those failures are tried again. A lockfile out of date, a package that does not exist or a
# script that fails ends at once, with Bun's own message and status.
bin="${BASH_SOURCE[0]%/*}"
real="${bin%/*}/bun"
case "${1:-}" in
  install | i | ci | add) ;;
  *) exec "$real" "$@" ;;
esac

# Bun's words for a tarball whose bytes are wrong.
broken='extracting tarball|Integrity check failed|IntegrityCheckFailed'
tries=3
said="$(mktemp)" || exec "$real" "$@"
trap 'rm -f "$said"' EXIT
for ((try = 1; ; try++)); do
  # Bun's output as it comes, its errors kept as well.
  { "$real" "$@" 2>&1 >&3 | tee "$said" >&2; status="${PIPESTATUS[0]}"; } 3>&1
  if [ "$status" = 0 ] || ((try == tries)) || ! grep -q -E "$broken" "$said"; then exit "$status"; fi
  # Full jitter, up to 2 and then 4 seconds, so jobs that failed together do not all come back at once.
  pause=$((RANDOM % (2 * try + 1)))
  echo "::warning title=bun install::A package arrived broken (try $try of $tries). Installing again in ${pause}s." >&2
  sleep "$pause"
done
