#!/usr/bin/env bash
# Fails a job at its start, with one clear line, when the runner image lacks a tool the job runs.
#
# GitHub replaces its runner images every week or so, and a tool nobody pinned can go with them:
# win25-vs2026/20261207.335 had no unzip in bash, and the Desktop build found out half an hour in,
# at "Fetch Tauri's bundling tools", with "unzip: command not found". This names every missing
# tool at once, with the image it ran on, before anything is built.
#
# Usage: check-runner-tools.sh <tool>...
# Each Windows job runs it first, with the tools its steps and the scripts they call run.
# scripts/runner-tools.test.ts fails when a Windows job runs a tool its list leaves out.
set -uo pipefail

image="${ImageOS:-unknown image} ${ImageVersion:-unknown version}"
missing=()
for tool in "$@"; do
  if found="$(command -v "$tool")"; then
    echo "$tool: $found"
  else
    missing+=("$tool")
  fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  # The runner image smoke run reports what is missing in its runner-image issue.
  if [ -n "${RUNNER_TOOLS_MISSING:-}" ]; then echo "${missing[*]}" > "$RUNNER_TOOLS_MISSING"; fi
  echo "::error::The runner image $image has no ${missing[*]}, which this job runs. Install it in the job, or run something the image lists (github.com/actions/runner-images)."
  exit 1
fi
echo "Runner image $image has every tool this job runs."
