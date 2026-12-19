#!/bin/bash
# Reset OpenBot Desktop on this Mac to a never-installed state, CopilotKit CLI sign-in included, so
# the next launch goes through sign-in, the evaluation agreement and Install as a new person's would.
# See docs/installer-runbook.md.
#
# Leaves alone: Docker Desktop and Podman themselves, Intelligence stacks OpenBot did not create,
# your browsers' own data, and images (downloading them again is slow; pass --images to remove them).
#
#   desktop/scripts/reset-test-machine.sh [--dry-run] [--yes] [--remove-app] [--images]
set -uo pipefail

BUNDLE_ID=ai.copilotkit.openbot.desktop
ROOT="${OPENBOT_ROOT:-$HOME/OpenBot}"
APP="${OPENBOT_APP:-/Applications/OpenBot.app}"
CLI_CONFIG="$HOME/Library/Preferences/copilotkit-config-nodejs"
# Compose projects: earlier apps used the folder's name, current ones `openbot-desktop`.
PROJECTS=(openbot openbot-desktop)
MACHINE=openbot # the Podman machine OpenBot creates (acquire::MACHINE)
APP_PROCESS="${APP##*/}/Contents/MacOS/openbot-desktop"

dry=0 yes=0 remove_app=0 images=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=1 ;;
    --yes | -y) yes=1 ;;
    --remove-app) remove_app=1 ;;
    --images) images=1 ;;
    -h | --help)
      sed -n '2,9p' "$0"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
run() { if ((dry)); then printf '    would run: %s\n' "$*"; else "$@"; fi; }
gone() { # remove the paths that exist
  local p
  for p in "$@"; do [[ -e "$p" || -L "$p" ]] && run rm -rf "$p"; done
  return 0
}

# The CLI the installed app runs, so logout and delete speak the same version as the app.
cli() {
  local b="$APP/Contents/Resources/cli-bundle"
  if [[ -x "$b/runtime/node" && -f "$b/cli/index.js" ]]; then
    "$b/runtime/node" "$b/cli/index.js" "$@"
  else
    npx --yes copilotkit "$@"
  fi
}

# `local delete` for OpenBot's stack, waiting out a CLI that is busy. The CLI's answer is left in `out`.
delete_stack() {
  local attempt
  for attempt in 1 2 3 4; do
    out=$(cli local delete --stack "$stack" --confirm-delete "$stack" --json 2>&1) && return 0
    grep -q local_command_busy <<<"$out" && ((attempt < 4)) || return 1
    echo "    CLI busy, retrying in 30s"
    # exact-wait: the CLI's own lock on this Mac.
    sleep 30
  done
  return 1
}

engines=()
command -v docker >/dev/null && docker info >/dev/null 2>&1 && engines+=(docker)
command -v podman >/dev/null && podman info >/dev/null 2>&1 && engines+=(podman)

stack=""
if [[ -f "$ROOT/.openbot-local-eval.json" ]]; then
  stack=$(jq -r 'select(.ownership == "created") | .stack // empty' "$ROOT/.openbot-local-eval.json" 2>/dev/null)
fi

say "Plan"
echo "    engines answering: ${engines[*]:-none}"
echo "    Intelligence stack OpenBot created: ${stack:-none recorded}"
((remove_app)) && echo "    also removing $APP"
((images)) && echo "    also removing OpenBot images"
if ((!dry && !yes)); then
  read -r -p "Reset OpenBot completely? [y/N] " answer
  [[ "$answer" == [yY]* ]] || {
    echo "Nothing changed."
    exit 1
  }
fi

say "Quitting OpenBot"
if pgrep -f "$APP_PROCESS" >/dev/null; then
  run osascript -e "quit app id \"$BUNDLE_ID\""
  for _ in $(seq 1 60); do
    ((dry)) && break
    pgrep -f "$APP_PROCESS" >/dev/null || break
    # exact-wait: waits for this Mac's own app to quit.
    sleep 1
  done
  pgrep -f "$APP_PROCESS" >/dev/null && run pkill -f "$APP_PROCESS"
else
  echo "    not running"
fi

# A killed app can leave host-side processes behind in the installation folder.
say "Stopping processes left running in $ROOT"
while read -r pid cwd; do
  [[ "$cwd" == "$ROOT" || "$cwd" == "$ROOT"/* ]] && {
    echo "    pid $pid ($cwd)"
    run kill "$pid"
  }
done < <(lsof -a -d cwd -u "$(id -un)" -Fpn 2>/dev/null | awk '/^p/{p=substr($0,2)} /^n/{print p, substr($0,2)}')

say "Deleting the Intelligence stack OpenBot created"
if [[ -z "$stack" ]]; then
  echo "    none recorded; other stacks are left alone"
elif ((dry)); then
  echo "    would run: copilotkit local delete --stack $stack --confirm-delete $stack --json"
else
  deleted=0
  delete_stack && deleted=1
  # Quit stops OpenBot's Podman machine with the stack, and the CLI deletes a stack only through an
  # engine that answers (`docker_unavailable`). Removing the machine below would then leave the
  # CLI's record of the stack behind, so the machine is started for the delete first.
  if ((!deleted)) && grep -q docker_unavailable <<<"$out" &&
    command -v podman >/dev/null && podman machine inspect "$MACHINE" >/dev/null 2>&1; then
    echo "    the engine did not answer; starting the Podman machine $MACHINE to delete the stack"
    podman machine start "$MACHINE" >/dev/null 2>&1 || echo "    could not start $MACHINE"
    delete_stack && deleted=1
  fi
  if ((deleted)); then
    echo "    deleted $stack"
  else
    echo "    could not delete $stack:"
    tail -5 <<<"$out" | sed 's/^/      /'
    # The CLI has no command that removes a stack's record without an engine that answers.
    echo "    left behind: the CLI's record of $stack (localStacks in $CLI_CONFIG/config.json)"
    echo "    and its folder $CLI_CONFIG/local-evaluation/$stack. OpenBot's next setup on a new"
    echo "    Podman machine forgets them; anywhere else, once the engine answers, run:"
    echo "      copilotkit local delete --stack $stack --confirm-delete $stack"
  fi
fi

say "Signing the CopilotKit CLI out and clearing the evaluation agreement"
if ((dry)); then
  echo "    would run: copilotkit logout"
else
  cli logout >/dev/null 2>&1 && echo "    signed out" || echo "    was not signed in"
fi
# Only this file: the same folder keeps the records of your other stacks.
gone "$CLI_CONFIG/local/eula-acceptance.json"

# macOS ships Bash 3.2, where an empty array is unset under `set -u`.
for engine in ${engines[@]+"${engines[@]}"}; do
  say "Removing OpenBot's containers, volumes and networks on $engine"
  ids="" vols="" nets=""
  for project in "${PROJECTS[@]}"; do
    ids+=$'\n'$("$engine" ps -aq --filter "label=com.docker.compose.project=$project")
    vols+=$'\n'$("$engine" volume ls -q --filter "label=com.docker.compose.project=$project")
    nets+=$'\n'$("$engine" network ls -q --filter "label=com.docker.compose.project=$project")
  done
  # The supervisor's per-Bot computers and their volumes carry no compose label: match them by
  # OpenBot's own namespace only, never a bare `openbot-` prefix, which also names other local
  # stacks (openbot-kite-demo, a worktree's start.sh) that this reset must leave alone.
  for project in "${PROJECTS[@]}"; do
    ids+=$'\n'$("$engine" ps -aq --filter "label=openbot.namespace=$project")
  done
  ids=$(echo "$ids" | sed '/^$/d' | sort -u)
  vols=$({
    echo "$vols"
    "$engine" volume ls -q | grep -E '^(openbot-desktop[_-]|openbot-(profile|workspace)-)'
  } | sed '/^$/d' | sort -u)
  nets=$(echo "$nets" | sed '/^$/d' | sort -u)
  # shellcheck disable=SC2086 # one argument per id
  [[ -n "$ids" ]] && run "$engine" rm -f $ids
  # shellcheck disable=SC2086
  [[ -n "$vols" ]] && run "$engine" volume rm -f $vols
  # shellcheck disable=SC2086
  [[ -n "$nets" ]] && run "$engine" network rm $nets
  if ((images)); then
    imgs=$("$engine" images --format '{{.Repository}}:{{.Tag}}' | grep -E '(^|/)openbot(-[a-z0-9-]+)?:' | sort -u)
    # shellcheck disable=SC2086
    [[ -n "$imgs" ]] && run "$engine" rmi -f $imgs
  fi
  [[ -z "$ids$vols$nets" ]] && echo "    nothing there"
done

if command -v podman >/dev/null && podman machine inspect "$MACHINE" >/dev/null 2>&1; then
  say "Removing the Podman machine OpenBot created ($MACHINE)"
  run podman machine rm -f "$MACHINE"
fi

say "Removing OpenBot's files"
gone "$ROOT" \
  "$HOME/Library/Application Support/$BUNDLE_ID" \
  "$HOME/Library/Application Support/OpenBot" \
  "$HOME/Library/Caches/$BUNDLE_ID" "$HOME/Library/Caches/OpenBot" "$HOME/Library/Caches/openbot-desktop" \
  "$HOME/Library/WebKit/$BUNDLE_ID" "$HOME/Library/WebKit/openbot-desktop" \
  "$HOME/Library/HTTPStorages/$BUNDLE_ID" \
  "$HOME/Library/Preferences/$BUNDLE_ID.plist" \
  "$HOME/Library/Saved Application State/$BUNDLE_ID.savedState"
shopt -s nullglob
gone "$HOME/Library/Application Support/"*/NativeMessagingHosts/ai.copilotkit.openbot*.json
shopt -u nullglob

if ((remove_app)); then
  say "Removing $APP"
  gone "$APP"
fi

say "Done. Open OpenBot from /Applications to start from the beginning."
# Docker Desktop keeps serving the folder it last mounted, so a reinstall into the recreated
# ~/OpenBot can fail with "bind source path does not exist" until Docker looks again. A new
# person's machine never had the folder, so restarting Docker Desktop is what makes this fresh.
if [[ -n "${engines[*]-}" ]]; then
  echo "    Restart Docker Desktop before reinstalling, or the first Start can fail with \"bind source path does not exist\"."
fi
