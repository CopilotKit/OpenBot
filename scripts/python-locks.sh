#!/usr/bin/env bash
# Compiles each Python Bot's lockfiles: requirements.in to requirements.txt, and
# requirements-test.in to requirements-test.txt, every package at one version with its hashes.
#
# The image and CI install only the compiled files, with `pip install --require-hashes --no-deps`,
# so a package released upstream reaches neither until its lock is compiled again here and the
# change goes through CI. Unlocked, a fresh resolve took whatever PyPI had that minute: on
# 2026-12-04 opentelemetry-api 1.46.0 came out at 17:20 UTC, FastAPI's built-in telemetry called
# its logs API the old way, every request to a Python Bot answered 500, and every image or CI run
# built after that minute was broken without a line of ours changing.
#
#   scripts/python-locks.sh                    every Bot
#   scripts/python-locks.sh agent-adk ...      the Bots named
#
# A compile keeps every version already in the lock that still satisfies requirements.in, so editing
# one line moves only what that line needs. UPGRADE=1 moves every package to its newest release
# instead; run the Bot's tests (and, for a model client, the model check in docs/releasing.md).
#
# Nothing newer than EXCLUDE_NEWER is taken (default: three days ago, the same age the repository
# waits for npm releases in renovate.json), so a lock never takes a release on its first day. Set
# it to a timestamp, `EXCLUDE_NEWER=2026-12-04T17:00:00Z`, to compile against PyPI as it was then.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v uv > /dev/null; then
  echo "uv is not installed: https://docs.astral.sh/uv/getting-started/installation/" >&2
  exit 1
fi

if [ -z "${EXCLUDE_NEWER:-}" ]; then
  # GNU date, then BSD date (macOS).
  EXCLUDE_NEWER="$(date -u -d '3 days ago' +%Y-%m-%dT%H:%M:%SZ 2> /dev/null \
    || date -u -v-3d +%Y-%m-%dT%H:%M:%SZ)"
fi

upgrade=()
if [ "${UPGRADE:-}" = 1 ]; then
  upgrade=(--upgrade)
fi

if [ "$#" -gt 0 ]; then
  bots=("$@")
else
  bots=()
  for input in agent-*/requirements.in; do
    bots+=("$(dirname "$input")")
  done
fi

for bot in "${bots[@]}"; do
  bot="${bot%/}"
  if [ ! -f "$bot/requirements.in" ]; then
    echo "$bot has no requirements.in" >&2
    exit 1
  fi
  # Every platform the images and CI run on (linux amd64 and arm64) and a developer's Mac, at the
  # images' Python. Run from the Bot's folder, so the files name each other by relative path.
  # A Bot's overrides.txt, when it has one, replaces what a package of its own asks for (uv's
  # --override), for both locks. For a package that pins a dependency to one exact version the Bot
  # has to run newer; the file says which and why.
  override=()
  if [ -f "$bot/overrides.txt" ]; then
    override=(--override overrides.txt)
  fi
  for name in requirements requirements-test; do
    [ -f "$bot/$name.in" ] || continue
    echo "$bot/$name.txt"
    (
      cd "$bot"
      uv pip compile "$name.in" \
        ${override[@]+"${override[@]}"} \
        --quiet \
        --universal \
        --python-version 3.12 \
        --generate-hashes \
        --exclude-newer "$EXCLUDE_NEWER" \
        ${upgrade[@]+"${upgrade[@]}"} \
        --custom-compile-command "scripts/python-locks.sh $bot" \
        --output-file "$name.txt"
    )
  done
done
