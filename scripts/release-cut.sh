#!/usr/bin/env bash
# Cuts a stable release from the start to the merge, as the person who runs it (docs/releasing.md,
# "Cutting one"). Every release comes from its own release/X.Y branch, never from main, and main is
# never frozen: it keeps taking pull requests the whole time.
#
# 1. Runs Create release PR (release.yml) on main, and waits for it. It cuts release/X.Y from the
#    commit of main you name (default main's tip; its CI must not be red), or brings that commit
#    into release/X.Y when the branch exists (a patch), and opens the release PR into the branch.
# 2. Starts the release PR's checks as you, by closing and reopening it. (Create release PR opens it
#    with the CI App's token, whose pull request starts them too; this makes sure.)
# 3. Waits until every check on the release PR has passed, its `release freeze` check among them,
#    which passes only once the OpenBot server images and release files it publishes are there
#    (.github/workflows/release-freeze-check.yml). A release branch has no required checks of its
#    own, so this waits for all of them and merges nothing while one is pending or has failed.
# 4. Merges it as you (a merge commit, at the head it checked: the repository allows no squash).
#    The merge commit's tree is the release PR's, one commit on top of release/X.Y, so it publishes
#    the same release a squash did. It has to be you, not a workflow: a merge made with a
#    workflow's token starts no workflow, and Publish release runs on that push.
#
# Needs gh, signed in as a person who may push to the release branch (`gh auth status`). Prints the
# pull request and Publish release's run as it goes. Stopped before step 4, run step 4 by hand.
#
# Usage: bash scripts/release-cut.sh <patch|minor|major> [<commit on main>]
set -euo pipefail

usage="Usage: bash scripts/release-cut.sh <patch|minor|major> [<commit on main>]"
bump="${1:-}"
from="${2:-}"
case "$bump" in
  patch | minor | major) ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac
# A full commit SHA, as Create release PR's `from` takes it; empty is main's tip.
if [ -n "$from" ] && ! [[ "$from" =~ ^[0-9a-f]{40}$ ]]; then
  echo "The commit must be a full 40-character SHA on main. $usage" >&2
  exit 2
fi
repo="${RELEASE_CUT_REPOSITORY:-CopilotKit/OpenBot}"
poll="${RELEASE_CUT_POLL:-30}"
gh=(bash "$(dirname "$0")/gh.sh")

fail() {
  echo "$1" >&2
  exit 1
}

nap() {
  # A poll of GitHub's API, and up to half a poll more at random, so no two polls keep one beat.
  sleep "$poll"
  sleep "$((RANDOM % (poll / 2 + 1)))"
}

# 1. Create release PR, told apart from any run before it by its id.
before="$("${gh[@]}" run list -R "$repo" --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId // 0')"
dispatch=(workflow run release.yml -R "$repo" --ref main -f bump="$bump" -f kind=stable)
if [ -n "$from" ]; then
  dispatch+=(-f from="$from")
fi
"${gh[@]}" "${dispatch[@]}"
run=""
for _ in $(seq 1 20); do
  run="$("${gh[@]}" run list -R "$repo" --workflow release.yml --event workflow_dispatch --limit 5 --json databaseId --jq "[.[] | select(.databaseId > $before)] | last | .databaseId // empty")"
  [ -n "$run" ] && break
  nap
done
[ -n "$run" ] || fail "Create release PR did not start. See https://github.com/$repo/actions/workflows/release.yml"
echo "Create release PR: https://github.com/$repo/actions/runs/$run"
while :; do
  state="$("${gh[@]}" run view "$run" -R "$repo" --json status,conclusion --jq '.status + " " + .conclusion')"
  [ "${state%% *}" = completed ] && break
  nap
done
[ "${state#* }" = success ] || fail "Create release PR ended ${state#* }: https://github.com/$repo/actions/runs/$run"

# The release PR goes into its release branch. One into main is not a release and is never merged.
found="$("${gh[@]}" pr list -R "$repo" --state open --json number,headRefName,baseRefName --jq '[.[] | select(.headRefName | startswith("release/publish/"))] | first | if . then "\(.number) \(.baseRefName)" else empty end')"
[ -n "$found" ] || fail "Create release PR passed but no release PR is open: https://github.com/$repo/actions/runs/$run"
pr="${found%% *}"
base="${found#* }"
[[ "$base" =~ ^release/[0-9]+\.[0-9]+$ ]] || fail "The release PR #$pr goes into $base, not its release branch: nothing is released from main. https://github.com/$repo/pull/$pr"
echo "The release PR, into $base: https://github.com/$repo/pull/$pr"

# 2. Its checks, started as you.
"${gh[@]}" pr close "$pr" -R "$repo" >/dev/null
"${gh[@]}" pr reopen "$pr" -R "$repo" >/dev/null
echo "Its checks are running. It merges once every one has passed, which includes the OpenBot server images being published."

# 3. Every check passed, `release freeze` among them, a few looks in a row (a check that starts late
# shows up meanwhile). A failure stops here: a person reads it.
green=0
while :; do
  merged="$("${gh[@]}" pr view "$pr" -R "$repo" --json state --jq .state)"
  case "$merged" in
    MERGED) break ;;
    CLOSED) fail "The release PR was closed without merging: https://github.com/$repo/pull/$pr" ;;
  esac
  # Exit status 8 is "checks still pending", which is an answer here, not a failure.
  checks="$("${gh[@]}" pr checks "$pr" -R "$repo" --json name,bucket --jq '([.[] | select(.name == "release freeze" and .bucket == "pass")] | length | tostring) + " " + ([.[].bucket] | unique | join(","))' || true)"
  freeze="${checks%% *}"
  buckets="${checks#* }"
  case ",$buckets," in
    *,fail,* | *,cancel,*) fail "A check on the release PR failed: https://github.com/$repo/pull/$pr/checks" ;;
  esac
  if [ "$freeze" != 0 ] && [[ ",$buckets," != *,pending,* ]]; then
    green=$((green + 1))
  else
    green=0
  fi
  if ((green >= 3)); then
    # 4. Merged as you, at exactly the head whose checks passed.
    head="$("${gh[@]}" pr view "$pr" -R "$repo" --json headRefOid --jq .headRefOid)"
    echo "Every check on the release PR passed; merging it into $base as you."
    "${gh[@]}" pr merge "$pr" -R "$repo" --merge --match-head-commit "$head"
  fi
  nap
done
echo "Merged into $base: https://github.com/$repo/pull/$pr. Publish release: https://github.com/$repo/actions/workflows/publish-release.yml"
