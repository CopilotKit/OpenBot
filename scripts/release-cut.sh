#!/usr/bin/env bash
# Cuts a stable release from the start to the merge, as the person who runs it (docs/releasing.md,
# "Cutting one"). One command in place of four hand-offs, each of which waited for a person:
#
# 1. Runs Create release PR (release.yml) on main, and waits for it.
# 2. Starts the release PR's checks as you, by closing and reopening it. A pull request a workflow
#    opens with its own token starts no checks of its own (GitHub: "events triggered by the
#    GITHUB_TOKEN will not create a new workflow run").
# 3. Turns on auto-merge (squash) as you. The release PR's `release freeze` check passes only once
#    the OpenBot server images and release files it publishes are there
#    (.github/workflows/release-freeze-check.yml), so it merges the moment they are, with nobody
#    watching. It has to be you, not a workflow: a merge made with a workflow's token starts no
#    workflow, and Publish release runs on that push.
# 4. Stays until it has merged. If every required check has passed and it is still open after a
#    few more looks (auto-merge waiting on a review the release does not get), it merges it as you,
#    which is what was done by hand before.
#
# Needs gh, signed in as a person who may merge to main (`gh auth status`). Prints the pull request
# and Publish release's run as it goes. Safe to stop with Ctrl-C after step 3: auto-merge stays on.
#
# Usage: bash scripts/release-cut.sh <patch|minor|major>
set -euo pipefail

bump="${1:-}"
case "$bump" in
  patch | minor | major) ;;
  *)
    echo "Usage: bash scripts/release-cut.sh <patch|minor|major>" >&2
    exit 2
    ;;
esac
repo="${RELEASE_CUT_REPOSITORY:-CopilotKit/OpenBot}"
poll="${RELEASE_CUT_POLL:-30}"
gh=(bash "$(dirname "$0")/gh.sh")

fail() {
  echo "$1" >&2
  exit 1
}

# 1. Create release PR, told apart from any run before it by its id.
before="$("${gh[@]}" run list -R "$repo" --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId // 0')"
"${gh[@]}" workflow run release.yml -R "$repo" --ref main -f bump="$bump" -f kind=stable
run=""
for _ in $(seq 1 20); do
  run="$("${gh[@]}" run list -R "$repo" --workflow release.yml --event workflow_dispatch --limit 5 --json databaseId --jq "[.[] | select(.databaseId > $before)] | last | .databaseId // empty")"
  [ -n "$run" ] && break
  # A poll of GitHub's API, and up to half a poll more at random, so no two polls keep one beat.
  sleep "$poll"
  sleep "$((RANDOM % (poll / 2 + 1)))"
done
[ -n "$run" ] || fail "Create release PR did not start. See https://github.com/$repo/actions/workflows/release.yml"
echo "Create release PR: https://github.com/$repo/actions/runs/$run"
while :; do
  state="$("${gh[@]}" run view "$run" -R "$repo" --json status,conclusion --jq '.status + " " + .conclusion')"
  [ "${state%% *}" = completed ] && break
  sleep "$poll"
  sleep "$((RANDOM % (poll / 2 + 1)))"
done
[ "${state#* }" = success ] || fail "Create release PR ended ${state#* }: https://github.com/$repo/actions/runs/$run"

pr="$("${gh[@]}" pr list -R "$repo" --state open --base main --json number,headRefName --jq '[.[] | select(.headRefName | startswith("release/publish/"))] | first | .number // empty')"
[ -n "$pr" ] || fail "Create release PR passed but no release PR is open: https://github.com/$repo/actions/runs/$run"
echo "The release PR: https://github.com/$repo/pull/$pr"

# 2. Its checks, started as you.
"${gh[@]}" pr close "$pr" -R "$repo" >/dev/null
"${gh[@]}" pr reopen "$pr" -R "$repo" >/dev/null
echo "Its checks are running."

# 3. Auto-merge, as you.
"${gh[@]}" pr merge "$pr" -R "$repo" --auto --squash
echo "It merges itself once its checks pass, which includes the OpenBot server images being published."

# 4. Until it has merged.
green=0
while :; do
  merged="$("${gh[@]}" pr view "$pr" -R "$repo" --json state --jq .state)"
  case "$merged" in
    MERGED) break ;;
    CLOSED) fail "The release PR was closed without merging: https://github.com/$repo/pull/$pr" ;;
  esac
  # Exit status 8 is "checks still pending", which is an answer here, not a failure.
  buckets="$("${gh[@]}" pr checks "$pr" -R "$repo" --required --json bucket --jq '[.[].bucket] | unique | join(" ")' || true)"
  if [ "$buckets" = pass ]; then
    green=$((green + 1))
  else
    green=0
  fi
  if ((green >= 3)); then
    echo "Every required check passed and auto-merge has not merged it, so merging it as you."
    "${gh[@]}" pr merge "$pr" -R "$repo" --squash --admin
  fi
  sleep "$poll"
  sleep "$((RANDOM % (poll / 2 + 1)))"
done
echo "Merged: https://github.com/$repo/pull/$pr. Publish release: https://github.com/$repo/actions/workflows/publish-release.yml"
