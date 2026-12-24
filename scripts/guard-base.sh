#!/usr/bin/env bash
# THE BRANCH "GUARDS ON MAIN'S TIP" MERGES A PULL REQUEST ONTO (.github/workflows/guards.yml): the
# pull request's own base. A pull request into main is merged onto main's tip, as it always was. One
# into a long-lived branch (harness-cc) is merged onto that branch's tip, which is where it lands:
# merged onto main, it went red on every pull request into harness-cc whenever main changed a file
# harness-cc had changed too, until someone merged main into harness-cc (FOUND 15 Dec 2026, #4087 and
# #4088). The branch's own merge into main is a pull request into main, so it still meets main's tip
# before it lands.
#
# Usage: bash scripts/guard-base.sh [<base ref>]
# The base ref is the event's `github.base_ref`: a pull request's base branch, empty on a dispatch.
# guards-sweep.yml dispatches the guards only for pull requests into main (scripts/guards-on-tip.ts,
# baseRefName "main"), so empty is main. Prints the branch name.
set -euo pipefail
base="${1:-}"
base="${base#refs/heads/}"
if [ -z "$base" ]; then base=main; fi
# A branch name, never anything git or the shell reads as an option or an expression.
if [[ ! "$base" =~ ^[A-Za-z0-9._/-]+$ ]] || [[ "$base" == -* ]]; then
  echo "Not a branch name: $base" >&2
  exit 2
fi
echo "$base"
