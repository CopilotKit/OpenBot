#!/usr/bin/env bash
# zizmor's online audits, asked of GitHub once a day for each `uses:` line, not once a run
# (.github/workflows/security_zizmor.yml and zizmor-advisories.yml).
#
# WHAT THEY COST, 12 Dec 2026: zizmor 1.32.0, over this repository's workflows with RUST_LOG=debug,
# asked api.github.com one thing: /advisories, once for each distinct action and version a run audits
# online (21 for every workflow here), from the Actions token's REST hour every workflow shares. The
# tags and branches its impostor-commit, ref-confusion and stale-action-refs audits read go over git
# to github.com, outside the REST hour. zizmor keeps its answers for one run only, and since v1.34.0
# keeps no cache across runs at all (https://docs.zizmor.sh/usage/). Every run audited every workflow
# online: 21 requests, up to 35 runs an hour on 11 Dec, most of them a pull request pushed again with
# the same `uses:` lines (154 pull request runs that day and night, 98 of them a branch's second run
# or later that day).
#
# So a run remembers, in the Actions cache (ACTIONS_RESULTS_URL with the job's runtime token: no REST
# request, and limits of its own, docs.github.com "Actions limits"), every `uses:` line the online
# audits passed today, keyed by the UTC day, zizmor's version, its configuration and these scripts:
# - pull_request and push: the `uses:` lines the commit added or changed (a pull request's merge
#   commit onto its base; a push's squashed commit onto the one before), less those a run passed
#   today. A new action, ref or version comment is still checked before merge, on the day it is new;
#   a push of the same pull request with no new line asks nothing. A pull request's run reads the
#   list its own runs and main's runs wrote; main's, main's.
# - anything else (zizmor-advisories.yml, daily): every audit online on everything, whatever the
#   list says, so an advisory published since is seen; what passes is the day's list on main.
# The online audits judge only a `uses:` line (the action, its ref and the version comment beside it:
# known-vulnerable-actions, impostor-commit, ref-confusion, stale-action-refs, ref-version-mismatch;
# https://docs.zizmor.sh/audits/), so a line that passed today passes again today, unless GitHub
# publishes an advisory in between, which the next daily run sees. A line the commit did not touch
# can bring no new finding of theirs but a new advisory, which the daily run sees too. zizmor runs on
# the whole of each file that holds a line still to ask about (it audits files, not lines).
#
# A line goes on the list only when zizmor ran its online audits and found nothing: never after a
# finding, and never when GitHub refused them and scripts/zizmor.sh ran the offline audits instead.
#
# Usage: scripts/zizmor-online.sh <event> <zizmor arguments...>
#   ZIZMOR_AUDITED   the day's list, one `uses:` value a line (restored by actions/cache; written here)
#   GITHUB_OUTPUT    gets `save=true` when the list grew, for the step that saves it
set -euo pipefail
event="$1"
shift
list="${ZIZMOR_AUDITED:?names the list of uses: lines audited today}"
mkdir -p "$(dirname "$list")"
touch "$list"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

kinds=('.github/workflows/*.yml' '.github/workflows/*.yaml' '.github/actions/*/action.yml' '.github/actions/*/action.yaml')
files=()
# The paths on stdin, one a line, into `files` (bash 3.2, which every Mac ships, has no mapfile).
read_files() {
  local path
  while IFS= read -r path; do files+=("$path"); done
}

# The value of each `uses:` key on stdin's lines (a diff's `+` lines too): the action, its ref and
# any comment, as written. A local action or workflow (./ or $/) asks GitHub nothing.
uses_of() {
  sed -nE 's/^[+]?[[:space:]]*(-[[:space:]]+)?["'\'']?uses["'\'']?:[[:space:]]*(.*[^[:space:]])[[:space:]]*$/\2/p' |
    { grep -Ev '^["'\'']?(\.|\$)/' || true; } | sort -u
}

case "$event" in
  pull_request | push)
    # The commit's first parent: the base a pull request merges onto, or main before a push.
    read_files < <(git diff --name-only --diff-filter=AMR HEAD^1 HEAD -- "${kinds[@]}")
    if [ "${#files[@]}" = 0 ]; then
      echo "No workflow or action changed: the online audits of everything run daily (zizmor-advisories.yml)."
      exit 0
    fi
    git diff -U0 HEAD^1 HEAD -- "${files[@]}" | { grep -E '^\+[^+]' || true; } | uses_of > "$work/new"
    ;;
  *)
    # The daily run starts from an empty list: every line is asked about.
    : > "$list"
    read_files < <(git ls-files -- "${kinds[@]}")
    if [ "${#files[@]}" = 0 ]; then
      echo "No workflow or action here."
      exit 0
    fi
    cat "${files[@]}" | uses_of > "$work/new"
    ;;
esac

# What today's list does not hold yet.
{ grep -Fxv -f "$list" "$work/new" || true; } > "$work/ask"
new="$(grep -c . "$work/new" || true)"
ask="$(grep -c . "$work/ask" || true)"
if [ "$ask" = 0 ]; then
  if [ "$new" = 0 ]; then
    echo "No uses: line added or changed: the online audits of everything run daily (zizmor-advisories.yml)."
  else
    echo "Every uses: line this changed passed the online audits today, $new of them: GitHub is not asked again."
  fi
  exit 0
fi
echo "The online audits ask GitHub about $ask uses: line(s) no run passed today:"
sed 's/^/  /' "$work/ask"

audit=()
if [ "$event" = pull_request ] || [ "$event" = push ]; then
  for file in "${files[@]}"; do
    uses_of < "$file" > "$work/here"
    if grep -Fxq -f "$work/ask" "$work/here"; then audit+=("$file"); fi
  done
  if [ "${#audit[@]}" = 0 ]; then
    echo "::error title=zizmor::No file holds the uses: lines to ask about: scripts/zizmor-online.sh reads them wrong."
    exit 1
  fi
else
  audit=(.)
fi

export ZIZMOR_FELL_BACK="$work/fell-back"
code=0
bash scripts/zizmor.sh "$@" "${audit[@]}" || code=$?
if [ "$code" != 0 ]; then exit "$code"; fi
if [ -e "$ZIZMOR_FELL_BACK" ]; then
  echo "GitHub refused the online audits: nothing goes on today's list, so the next run asks again."
  exit 0
fi

# Every line in what was audited passed: on today's list.
if [ "${audit[0]}" = . ]; then audit=("${files[@]}"); fi
cat "${audit[@]}" | uses_of | sort -u - "$list" > "$work/list"
cp "$work/list" "$list"
echo "save=true" >> "${GITHUB_OUTPUT:-/dev/null}"
