#!/usr/bin/env bash
#
# Start the local OpenBot stack and verify each service answers as OpenBot.
# Safe to rerun: matching services are left running, and unrelated port holders are reported.
#
# ONE STACK PER CHECKOUT, SIDE BY SIDE. What it starts, reuses and stops is this checkout's own
# (scripts/stack-own.sh): the main checkout on the default ports (3010, 3001, ...) and in Compose's
# own project, each `git worktree` on a block of ports and in a project of its own. Another
# checkout's server, app, containers and Bot computers are never reused, restarted or stopped.

# Before anything else, and before the `set` line below, which is itself bash-only: this file is
# bash, and being read by `sh` used to end it with exit 1 and no output at all. See that file.
. "$(dirname "$0")/require-bash.sh"
# `holder`, `running` and `stop_matching`, which also work in Git Bash on Windows. See that file.
. "$(dirname "$0")/processes.sh"
# This checkout's slot, ports and name. See that file.
. "$(dirname "$0")/stack-own.sh"

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"
# As lsof reports a process's directory, for telling this checkout's processes from another's.
ROOT_REAL="$(pwd -P)"
if [ -f "$ROOT/.openbot-update-journal.json" ]; then
  # Only the exact in-flight updater operation may start before acceptance. A normal startup
  # must not run source whose migration/activation was interrupted.
  bun "$ROOT/scripts/update.ts" local assert-start --root "$ROOT"
fi
if [ -f "$ROOT/.openbot-release.json" ] && [ -z "${OPENBOT_UPDATE_OPERATION:-}" ]; then
  # Keep ordinary host restarts on the accepted build identity. Quoting each export treats
  # release strings as data; no shell text from metadata is evaluated.
  release_environment="$(bun "$ROOT/scripts/update.ts" local build-environment --root "$ROOT")"
  while IFS= read -r release_setting; do
    export "$release_setting"
  done <<< "$release_environment"
fi
# OPENBOT_LOG_DIR, for a second stack from the same checkout (a test run, say): it keeps its logs
# apart rather than over the logs of a stack a developer already has running.
LOGS="${OPENBOT_LOG_DIR:-$ROOT/.logs}"
mkdir -p "$LOGS"

if [ ! -f "$ROOT/.env" ]; then
  printf '\033[31m%s\033[0m\n' ".env is missing. Copy .env.example to .env and fill in the required settings."
  exit 1
fi

# The environment first, then .env, then the default. Compose and the API server both read .env, so a
# port or token configured there is what this script must use as well.
setting() {
  local name="$1" fallback="$2" value="${!1:-}"
  if [ -z "$value" ]; then
    # `|| true`, BECAUSE A KEY THIS FUNCTION HAS A DEFAULT FOR IS ROUTINELY ABSENT FROM `.env`.
    #
    # That is the whole reason the second argument exists: `.env.example` does not list `APP_PORT`,
    # so a perfectly ordinary `.env` has no line for it. `grep` finding nothing is an exit status of
    # 1, `pipefail` makes it the pipeline's, and `set -e` then killed the script on the way to the
    # fallback that was sitting right there — before the first line of output, so the failure
    # named neither the key nor the file.
    #
    # Under bash that status did not escape the command substitution and the fallback won, which is
    # why this stood for as long as it did: the bug was invisible until somebody ran the script with
    # `sh`, where the same code exits 1 in silence. The refusal at the top of this file now names
    # that, and this closes the trap underneath it — an absent key takes the default in either
    # shell, which is what the argument always promised.
    value="$(file_setting "$name")"
  fi
  printf '%s' "${value:-$fallback}"
}
# What `.env` alone says for a key, or nothing.
file_setting() {
  grep -E "^$1=" "$ROOT/.env" | tail -1 | cut -d= -f2- | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" || true
}

# This checkout's slot, and from it its ports (scripts/stack-own.sh): the defaults for the main
# checkout and for an OpenBot that is not a git checkout, a block of its own for each worktree. A
# port the environment or .env names wins, except a .env line that only repeats a default port, as
# a .env copied from the main checkout does.
CHECKOUT="$(stack_own_checkout "$ROOT")"
if ! SLOT="$(stack_own_local_slot "$ROOT" "$CHECKOUT")"; then
  printf '\033[31m%s\033[0m\n' "Every slot for a local stack on this machine is held ($(stack_own_slots_dir)/local). Stop a stack you no longer need, or delete the worktrees you have finished with."
  exit 1
fi
port() { stack_own_port_setting "${!1:-}" "$(file_setting "$1")" "$SLOT" "$2"; }
# Off slot 0, each .env address on this machine at a default port (TRUSTED_ORIGINS at 3010, ...)
# names the main checkout's stack, so it is moved to this slot's port and exported, and everything
# below, the server's settings included (scripts/server-env.ts), reads the moved one.
stack_own_export_moved "$ROOT/.env" "$SLOT"
# A worktree's Compose project and Bot computer namespace are its own. Only the environment may name
# others there: a .env line for either is the main checkout's, copied. The main checkout keeps
# Compose's own project and the computers' default namespace, so its data is where it was.
if [ "$CHECKOUT" = linked ]; then
  COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-$(stack_own_name openbot "$ROOT" linked)}"
  COMPUTER_NAMESPACE="${COMPUTER_NAMESPACE:-$COMPOSE_PROJECT_NAME}"
  export COMPOSE_PROJECT_NAME COMPUTER_NAMESPACE
fi

# The tag of the OpenBot images the server, computer and supervisor run from:
# backend-images.env, unless the environment or .env names another build. Compose reads it as
# OPENBOT_BACKEND_TAG. Without it Compose would ask for a tag that does not exist.
BACKEND_TAG_PINNED="$(sed -n 's/^OPENBOT_BACKEND_TAG=//p' "$ROOT/backend-images.env" 2>/dev/null | tail -1 || true)"
OPENBOT_BACKEND_TAG="$(setting OPENBOT_BACKEND_TAG "$BACKEND_TAG_PINNED")"
if [ -z "$OPENBOT_BACKEND_TAG" ]; then
  printf '\033[31m%s\033[0m\n' "backend-images.env names no OPENBOT_BACKEND_TAG, so there is no OpenBot image to run."
  exit 1
fi
export OPENBOT_BACKEND_TAG

APP_PORT="$(port APP_PORT app)"
SERVER_PORT="$(port SERVER_PORT server)"
COMPUTER_PORT="$(port COMPUTER_PORT computer)"
LANGGRAPH_PORT="$(port LANGGRAPH_PORT langgraph)"
LANGGRAPH_TS_PORT="$(port LANGGRAPH_TS_PORT langgraph_ts)"
SUPERVISOR_PORT="$(port SUPERVISOR_PORT supervisor)"
# The database's, for a docker-compose.override.yml that publishes it: docker-compose.yml does not.
# Exported, so Compose reads this one and never a copied .env's.
POSTGRES_PORT_SET="$(setting POSTGRES_PORT "")"
POSTGRES_PORT="$(port POSTGRES_PORT postgres)"
export POSTGRES_PORT
# Through `setting`, like every other key here, so `.env` counts as the comment above says and as
# docs/configuration.md tells people to rely on. Read from the environment alone, `false` in `.env`
# was ignored: the supervisor was still started and the server still told to use it.
ONE_COMPUTER_EACH="$(setting OPENBOT_ONE_COMPUTER_EACH true)"
export APP_PORT SERVER_PORT

# The secret the server sends to a managed Bot, generated and written back on first run.
#
# Not a fixed default like the two above. Those reach services bound to loopback; a Bot publishes a
# port, so a well-known token from a public repository would be no boundary at all. Generated once
# per machine and persisted, because the server and the Bot are separate processes that have to
# agree on it across restarts.
#
# Written into .env rather than exported for this run alone, so `docker compose up` by hand later
# sees the same value the script used.
# The laptop stack runs the managed Bot, the LangGraph harness (agent-langgraph-agui), on
# LANGGRAPH_PORT. The one-container image does not, so
# this default stays in the script rather than in .env: a `docker run --env-file .env` must not
# inherit a URL that points at a process the image does not contain.
#
# The personal edition runs its Personal Assistant inside the server, so it starts no managed Bot and
# names no managed endpoint unless .env does. Its one computer carries only the one person's Bots, so
# it is started as theirs, which lets them record in a Bot's browser (agent-computer's person-access.ts).
EDITION="$(setting OPENBOT_EDITION team)"
if [ "$EDITION" = "personal" ]; then
  MANAGED_AGENT_AG_UI_URL="$(setting MANAGED_AGENT_AG_UI_URL "")"
  COMPUTER_PERSON_ID=personal
else
  MANAGED_AGENT_AG_UI_URL="$(setting MANAGED_AGENT_AG_UI_URL "http://127.0.0.1:${LANGGRAPH_PORT}/")"
  COMPUTER_PERSON_ID=
fi
# The TypeScript LangGraph engine, which new Bots run on, in every edition. The server refuses a Bot
# made for the engine when it cannot reach one, rather than run it on its built-in agent, so the
# personal edition starts it and names it too.
LANGGRAPH_TS_AG_UI_URL="$(setting LANGGRAPH_TS_AG_UI_URL "http://127.0.0.1:${LANGGRAPH_TS_PORT}/")"
export MANAGED_AGENT_AG_UI_URL LANGGRAPH_TS_AG_UI_URL COMPUTER_PERSON_ID

# Whether this run minted a secret that something already running may not have.
#
# A process that is answering is not necessarily a process holding the current configuration, and
# the two are easy to confuse because one is observable and the other is not. Everything below that
# skips work because a service "is already up" has to consult this first.
SECRETS_ROTATED=false

# Write NAME=VALUE into .env: in place of a line that names it, or as a new line.
write_env_setting() {
  local name="$1" value="$2" tmp
  if grep -qE "^$name=" "$ROOT/.env"; then
    tmp="$(mktemp)"
    grep -vE "^$name=" "$ROOT/.env" > "$tmp"
    printf '%s=%s\n' "$name" "$value" >> "$tmp"
    mv "$tmp" "$ROOT/.env"
  else
    printf '\n%s=%s\n' "$name" "$value" >> "$ROOT/.env"
  fi
}

# The values these two had before they were minted: fixed strings, printed in this repository, that
# this script and docker-compose.yml fell back to when .env left them blank.
PUBLISHED_SUPERVISOR_TOKEN=openbot-dev-supervisor-token
PUBLISHED_COMPUTER_TOKEN=openbot-dev-computer-token

# The secret the supervisor requires of the server, and the one every computer requires, each
# generated once and kept in .env with the secrets below.
#
# NOT A FIXED DEFAULT ANY MORE. Each per-Bot computer's token is derived from COMPUTER_TOKEN and
# whose computer it is (shared/computer-token.ts), so with the published default anybody could
# work out every computer's token. An installation still holding a published one has it replaced
# here, once: the containers are made again with the new ones below, the supervisor replaces each
# computer still holding a token it no longer hands out, and every volume (profiles, files, the
# database) is kept.
SUPERVISOR_TOKEN="$(setting SUPERVISOR_TOKEN "")"
if [ -z "$SUPERVISOR_TOKEN" ] || [ "$SUPERVISOR_TOKEN" = "$PUBLISHED_SUPERVISOR_TOKEN" ]; then
  SECRETS_ROTATED=true
  SUPERVISOR_TOKEN="$(openssl rand -hex 32)"
  write_env_setting SUPERVISOR_TOKEN "$SUPERVISOR_TOKEN"
  printf '\033[2m%s\033[0m\n' "Generated SUPERVISOR_TOKEN and wrote it to .env."
fi
COMPUTER_TOKEN="$(setting COMPUTER_TOKEN "")"
if [ -z "$COMPUTER_TOKEN" ] || [ "$COMPUTER_TOKEN" = "$PUBLISHED_COMPUTER_TOKEN" ]; then
  SECRETS_ROTATED=true
  COMPUTER_TOKEN="$(openssl rand -hex 32)"
  write_env_setting COMPUTER_TOKEN "$COMPUTER_TOKEN"
  printf '\033[2m%s\033[0m\n' "Generated COMPUTER_TOKEN and wrote it to .env."
fi

# The bundled database's password, generated once and kept in .env, where Compose reads it for the
# database and for the server's address of it. Only generated here: a new database is made with it,
# and one from an earlier release is given it below, just before the server starts with it. Saved
# first and changed second, so a start stopped in between is finished by the next one. A password
# .env or the environment already names is somebody's own and is kept.
PUBLISHED_POSTGRES_PASSWORD=openbot
# Set empty or to the earlier shared one, the environment would win over .env in Compose.
if [ -z "${POSTGRES_PASSWORD:-}" ] || [ "$POSTGRES_PASSWORD" = "$PUBLISHED_POSTGRES_PASSWORD" ]; then
  unset POSTGRES_PASSWORD
fi
case "$(setting POSTGRES_PASSWORD "")" in
  "" | "$PUBLISHED_POSTGRES_PASSWORD")
    # For its owner alone, before the password is in it.
    chmod 600 "$ROOT/.env"
    write_env_setting POSTGRES_PASSWORD "$(openssl rand -hex 32)"
    printf '\033[2m%s\033[0m\n' "Generated POSTGRES_PASSWORD and wrote it to .env."
    ;;
esac
# `checkDatabasePassword` or `applyDatabasePassword` of scripts/update-local.ts, which says what each
# does. `--no-env-file`: Compose reads .env itself. Prints what went wrong, never the password.
database_password() {
  bun --no-env-file -e "
    import { $1 } from './scripts/update-local.ts';
    try {
      const result = await $1({ root: process.cwd() });
      if (result === 'changed')
        console.log('  database: it now has the password of its own that .env names');
      if (result === 'open')
        console.log('  database: the login openbot still opens it with the password openbot, which every earlier release shared. See \"The database\'s password\" in docs/configuration.md');
      if (result === 'unknown')
        console.log('  database: could not check its password, so it was left as it is. See \"The database\'s password\" in docs/configuration.md');
    } catch (error) {
      console.error('  database: ' + error.message);
      process.exit(1);
    }"
}

MANAGED_AGENT_TOKEN="$(setting MANAGED_AGENT_TOKEN "")"
if [ -z "$MANAGED_AGENT_TOKEN" ]; then
  SECRETS_ROTATED=true
  MANAGED_AGENT_TOKEN="$(openssl rand -base64 32)"
  if grep -qE '^MANAGED_AGENT_TOKEN=' "$ROOT/.env"; then
    # A present but empty line, which is what .env.example ships.
    tmp="$(mktemp)"
    grep -vE '^MANAGED_AGENT_TOKEN=' "$ROOT/.env" > "$tmp"
    printf 'MANAGED_AGENT_TOKEN=%s\n' "$MANAGED_AGENT_TOKEN" >> "$tmp"
    mv "$tmp" "$ROOT/.env"
  else
    printf '\nMANAGED_AGENT_TOKEN=%s\n' "$MANAGED_AGENT_TOKEN" >> "$ROOT/.env"
  fi
  printf '\033[2m%s\033[0m\n' "Generated MANAGED_AGENT_TOKEN and wrote it to .env."
fi
export MANAGED_AGENT_TOKEN

# EVERY ENGINE REACHES ITS MODEL THROUGH THE SERVER'S MODEL GATEWAY, as in OpenBot Desktop, the
# image and the Helm chart: the token the engines present there, generated once and kept in .env,
# and the gateway's addresses on the Compose network (docker-compose.yml hands both to the server and
# every engine). The gateway adds the AI connection's key to each call and the provider's cache
# marks, so an engine that asks for no prompt cache of its own (Pydantic AI's, by default) still
# reads its conversation back from the cache. Without them a Bot's engine called the provider with
# the key in .env, marked nothing, and paid full price for its whole history on every step.
MODEL_GATEWAY_TOKEN="$(setting MODEL_GATEWAY_TOKEN "")"
if [ -z "$MODEL_GATEWAY_TOKEN" ]; then
  SECRETS_ROTATED=true
  MODEL_GATEWAY_TOKEN="$(openssl rand -hex 32)"
  write_env_setting MODEL_GATEWAY_TOKEN "$MODEL_GATEWAY_TOKEN"
  printf '\033[2m%s\033[0m\n' "Generated MODEL_GATEWAY_TOKEN and wrote it to .env."
fi
export MODEL_GATEWAY_TOKEN
OPENBOT_MODEL_GATEWAY_URL="$(setting OPENBOT_MODEL_GATEWAY_URL "http://server:3001/api/model-provider")"
MODEL_GATEWAY_OPENAI_URL="$(setting MODEL_GATEWAY_OPENAI_URL "$OPENBOT_MODEL_GATEWAY_URL/v1")"
MODEL_GATEWAY_ANTHROPIC_URL="$(setting MODEL_GATEWAY_ANTHROPIC_URL "$OPENBOT_MODEL_GATEWAY_URL/anthropic")"
export OPENBOT_MODEL_GATEWAY_URL MODEL_GATEWAY_OPENAI_URL MODEL_GATEWAY_ANTHROPIC_URL
# Kept in .env beside the token, so a `docker compose up` by hand later hands the engines the token
# and the addresses together: the token alone is a key the provider refuses.
for name in OPENBOT_MODEL_GATEWAY_URL MODEL_GATEWAY_OPENAI_URL MODEL_GATEWAY_ANTHROPIC_URL; do
  if ! grep -qE "^$name=" "$ROOT/.env"; then
    write_env_setting "$name" "${!name}"
  fi
done

# The secret a framework Bot presents when it calls a tool back through this server. The other
# direction of the pair above: that one is the server proving itself to the Bot, this one is the Bot
# proving itself to the server, and they are deliberately two different secrets.
#
# Generated here for the same reason, and it has to be. `.env.example` ships it empty, which is the
# right default for a deployment: absent, no Bot may call tools back and it is told so rather than
# quietly allowed. On a laptop that default meant every MCP tool was dead on arrival. An
# administrator could enable Google Drive, grant `search_files` to a Bot, read "May call this tool"
# on the grant screen, and get "This Bot has no credential for calling tools back through its
# deployment" on every single call, with no audit row, because the call never reached the server to
# be recorded.
AGENT_TOOL_TOKEN="$(setting AGENT_TOOL_TOKEN "")"
if [ -z "$AGENT_TOOL_TOKEN" ]; then
  SECRETS_ROTATED=true
  AGENT_TOOL_TOKEN="$(openssl rand -base64 32)"
  if grep -qE '^AGENT_TOOL_TOKEN=' "$ROOT/.env"; then
    # A present but empty line, which is what .env.example ships.
    tmp="$(mktemp)"
    grep -vE '^AGENT_TOOL_TOKEN=' "$ROOT/.env" > "$tmp"
    printf 'AGENT_TOOL_TOKEN=%s\n' "$AGENT_TOOL_TOKEN" >> "$tmp"
    mv "$tmp" "$ROOT/.env"
  else
    printf '\nAGENT_TOOL_TOKEN=%s\n' "$AGENT_TOOL_TOKEN" >> "$ROOT/.env"
  fi
  printf '\033[2m%s\033[0m\n' "Generated AGENT_TOOL_TOKEN and wrote it to .env."
fi
export AGENT_TOOL_TOKEN

# The install's own token. The server here runs in a container and, unless `.env` signs people in,
# for one person, and the personal edition only admits requests carrying its install's token: a
# browser once, through the address printed at the end, which leaves it a cookie, and this script's
# own checks of the server in a header. Generated once and kept in .env with the secrets above, so a
# browser that has been let in stays let in. A server where people sign in ignores it.
OPENBOT_INSTALL_TOKEN="$(setting OPENBOT_INSTALL_TOKEN "")"
if [ -z "$OPENBOT_INSTALL_TOKEN" ]; then
  SECRETS_ROTATED=true
  OPENBOT_INSTALL_TOKEN="$(openssl rand -hex 32)"
  if grep -qE '^OPENBOT_INSTALL_TOKEN=' "$ROOT/.env"; then
    tmp="$(mktemp)"
    grep -vE '^OPENBOT_INSTALL_TOKEN=' "$ROOT/.env" > "$tmp"
    printf 'OPENBOT_INSTALL_TOKEN=%s\n' "$OPENBOT_INSTALL_TOKEN" >> "$tmp"
    mv "$tmp" "$ROOT/.env"
  else
    printf '\nOPENBOT_INSTALL_TOKEN=%s\n' "$OPENBOT_INSTALL_TOKEN" >> "$ROOT/.env"
  fi
  printf '\033[2m%s\033[0m\n' "Generated OPENBOT_INSTALL_TOKEN and wrote it to .env."
fi
export OPENBOT_INSTALL_TOKEN
# Sent on every request this script makes of the server. Harmless where it is not asked for.
INSTALL_TOKEN_HEADER="X-OpenBot-Install-Token: $OPENBOT_INSTALL_TOKEN"

# The token as it goes in an address: every byte but the unreserved ones percent-encoded. One this
# script generated is hex and comes out as it went in.
url_encoded() {
  local text="$1" out="" char i
  for ((i = 0; i < ${#text}; i++)); do
    char="${text:i:1}"
    case "$char" in
      [a-zA-Z0-9.~_-]) out="$out$char" ;;
      *) out="$out$(printf '%%%02X' "'$char")" ;;
    esac
  done
  printf '%s' "$out"
}

green() { printf '\033[32m%s\033[0m\n' "$1"; }
red()   { printf '\033[31m%s\033[0m\n' "$1"; }
info()  { printf '\033[2m%s\033[0m\n' "$1"; }

# Does whatever holds this port answer as OpenBot, rather than merely answer?
#
# `curl -f` proves something is listening and returned 2xx. That is not the same claim, and the gap
# between them is not academic: any single-page app serves its own index.html for every path it does
# not recognise, so an unrelated dashboard sitting on a default port answers 200 to
# `/api/capabilities` as readily as this server does.
#
# When that happened here the cost was not a wrong answer, it was a wrong answer three stages later.
# `require_free_or_ours` reported "already up", the server was therefore never started, `wait_for`
# printed a green "server ready", and the run died at stage 3 parsing a mouthful of HTML as JSON —
# a JSON parse error standing in for "that port belongs to something else".
#
# So each surface is asked for something only it can produce.
identifies_as_openbot() {
  local port="$1" name="$2"
  case "$name" in
    # A field of this server's own payload. A stray 200 does not carry it.
    server)
      curl -fsS --max-time 3 -H "$INSTALL_TOKEN_HEADER" "http://localhost:$port/api/copilotkit/info" 2>/dev/null \
        | grep '"licenseStatus"' >/dev/null
      ;;
    # The app is static HTML with nothing to interrogate, so its title is the identity available.
    app)
      curl -fsS --max-time 3 "http://localhost:$port/" 2>/dev/null \
        | grep -i '<title>[^<]*OpenBot' >/dev/null
      ;;
    # Compose services on dedicated loopback ports, answering a route named for this stack.
    *)
      curl -fsS --max-time 3 "http://localhost:$port/health" >/dev/null 2>&1
      ;;
  esac
}

require_free_or_ours() {
  local port="$1" name="$2" who where
  who="$(holder "$port")"
  [ -z "$who" ] && return 0
  if identifies_as_openbot "$port" "$name"; then
    # OpenBot, but whose? Only this checkout's own is reused. Another checkout's (a worktree on the
    # same port) is that checkout's stack, and building on it would leave this one with a server or
    # app it can neither stop nor trust to be its code.
    if [ -n "$(port_pids_here "$port" "$ROOT_REAL")" ]; then
      info "  $name: already up on $port ($who)"
      return 0
    fi
    where="$(port_holder_directory "$port")"
    red "  $name: port $port is held by another checkout's OpenBot${where:+, running from $where}: $who"
    red "  Left it alone. Re-run with $(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')_PORT=<free port>, or stop that one from its own checkout."
    exit 1
  fi
  red "  $name: port $port is held by something that is not OpenBot: $who"
  # `tr`, not `${name^^}`, which is bash 4. macOS ships bash 3.2, where that expansion is a "bad
  # substitution" and the run ended on it instead of on this hint.
  red "  Re-run with $(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')_PORT=<free port>, or stop that process yourself."
  exit 1
}

# Why the server refused to start, or nothing while it has not. It writes its sentence to
# .openbot/refusal as it exits 78; on Linux that folder is this user's and the server's container
# runs as another, so it may not be able to. Then the shell it runs in (docker-compose.yml) says it
# refused, in the log, on the line after the server's own sentence.
REFUSED_LINE="The server refused to start (exit 78)"
REFUSAL_FILE="$ROOT/.openbot/refusal"
server_refusal() {
  if [ -s "${REFUSAL_FILE:-}" ]; then
    cat "$REFUSAL_FILE"
    return
  fi
  # The last line only: a server started again after a refusal has written more since.
  local last
  last="$(docker compose logs --no-log-prefix --tail 2 server 2>/dev/null || true)"
  case "${last##*$'\n'}" in
    *"$REFUSED_LINE"*) printf '%s\n' "${last%%$'\n'*}" ;;
  esac
}

# As wait_for, but satisfied only by OpenBot answering, not by anything answering.
wait_for_openbot() {
  local port="$1" name="$2" tries="${3:-40}"
  for _ in $(seq 1 "$tries"); do
    identifies_as_openbot "$port" "$name" && { green "  $name ready"; return 0; }
    # A server that refuses to start will not answer, so waiting out the tries would only hide the
    # reason behind "never answered".
    if [ "$name" = server ]; then
      local refused
      refused="$(server_refusal)"
      if [ -n "$refused" ]; then
        red "  The server refused to start: $refused"
        red "  Change that setting, then run this script again. Log: docker compose logs server"
        exit 1
      fi
    fi
    # exact-wait: polls this machine's own OpenBot port.
    sleep 1
  done
  red "  $name never answered as OpenBot on port $port"
  red "  Either it failed to start, or that port belongs to another process."
  red "  Log: $(log_of "$name")"
  exit 1
}

wait_for() {
  local url="$1" name="$2" tries="${3:-40}"
  for _ in $(seq 1 "$tries"); do
    # not a download: a readiness probe of this machine's server, polled in a loop, which is its retry
    curl -fsS --max-time 3 "$url" >/dev/null 2>&1 && { green "  $name ready"; return 0; }
    # exact-wait: polls a server this machine runs.
    sleep 1
  done
  red "  $name never became ready at $url"
  red "  Log: $(log_of "$name")"
  exit 1
}

# Where a service's output is: the app's in this run's log folder, everything else in Compose.
log_of() {
  case "$1" in
    app) printf '%s' "$LOGS/$1.log" ;;
    *) printf '%s' "docker compose logs $1" ;;
  esac
}

# A server an earlier start of this checkout ran on the host from source, by the command it was
# started with and the checkout it runs from. Another repository's stack runs its server by
# the same command line, from its own checkout, and is left running.
stop_server_processes_for_restart() {
  stop_matching_here "bun --env-file=../.env src/production-entry.ts" "$ROOT_REAL"
  stop_matching_here "bun --env-file=../.env src/index.ts" "$ROOT_REAL"
}

echo
echo "OpenBot"
echo "======="
if [ "$SLOT" != 0 ]; then
  info "  this checkout's own stack: slot $SLOT, app $APP_PORT, server $SERVER_PORT, database $POSTGRES_PORT"
fi

# Provision the installation's Composio project with the existing CLI sign-in, independently of
# Learning. The helper preserves supplied keys and Arcade. The server is started with the resulting
# .env below. Bun preserves exported values over .env, including empty strings. A child cannot change
# this shell's environment, so clear only blank overrides before setup and later server processes.
#
# Best-effort, like Learning below. It used to run bare under `set -e`, so a checkout with no key
# could not start at all while offline, signed out of the CLI, on a CLI without
# `integrations composio provision`, or against an Ops without the provisioning service. A failure
# is now the helper's one-line reason, and OpenBot starts with apps unavailable.
if [[ "${COMPOSIO_API_KEY:-}" != *[![:space:]]* ]]; then
  unset COMPOSIO_API_KEY
fi
COMPOSIO_BEFORE="$(setting COMPOSIO_API_KEY "")"
if COMPOSIO_LINE="$(bun scripts/setup-composio.ts 2>&1 | tail -1)"; then
  info "  $COMPOSIO_LINE"
else
  red "  Composio: apps are unavailable this run. ${COMPOSIO_LINE:-The Composio setup did not run.}"
fi
# Whatever the helper reported, a key that is new in .env must reach a server that is already up.
if [ -z "$COMPOSIO_BEFORE" ] && [ -n "$(setting COMPOSIO_API_KEY "")" ]; then
  SECRETS_ROTATED=true
fi

# The server runs in a container on the Compose network, below, so the Bots and the supervisor are
# told where it is before they start: the Bots call their tools back through it there.
OPENBOT_TOOL_URL="$(setting OPENBOT_TOOL_URL "http://server:3001/api/agent-tools/call")"
export OPENBOT_TOOL_URL
# This machine's loopback addresses, as a Bot's computer reaches them. The Recorder in a Bot's browser
# reaches OpenBot only at https or at loopback, so here it is handed the address this window uses,
# `http://127.0.0.1:$APP_PORT`, which inside a computer's container is that container: a recording
# made there was never saved. So each computer relays the app's and the server's ports to the
# server's container, and the port of an Intelligence gateway on this machine to this machine
# (COMPUTER_LOOPBACK_RELAYS in docs/configuration.md). docker-compose.yml hands the setting to the
# one computer and to the supervisor, which tells every computer it makes. One set in the
# environment or in .env wins.
loopback_relays() {
  local relays="$APP_PORT=server:3001" gateway
  if [ "$SERVER_PORT" != "$APP_PORT" ]; then
    relays="$relays,$SERVER_PORT=server:3001"
  fi
  gateway="$(printf '%s' "$(setting INTELLIGENCE_GATEWAY_WS_URL "")" \
    | sed -nE 's#^[a-zA-Z][a-zA-Z0-9+.-]*://(localhost|127\.0\.0\.1|\[::1\]):([0-9]+)(/.*)?$#\2#p')"
  if [ -n "$gateway" ] && [ "$gateway" != "$APP_PORT" ] && [ "$gateway" != "$SERVER_PORT" ]; then
    relays="$relays,$gateway=host.docker.internal:$gateway"
  fi
  printf '%s' "$relays"
}
COMPUTER_LOOPBACK_RELAYS="$(setting COMPUTER_LOOPBACK_RELAYS "$(loopback_relays)")"
export COMPUTER_LOOPBACK_RELAYS
# The Compose project this checkout's services run in: a worktree's own (above), or Compose's own
# for the main checkout.
COMPOSE_PROJECT="$(docker compose config --format json 2>/dev/null | bun -e 'process.stdout.write(JSON.parse(await Bun.stdin.text()).name ?? "")' 2>/dev/null || true)"
# A project another checkout started is that checkout's stack (two checkouts in folders of the same
# name share Compose's default): `up` here would recreate its containers from this checkout's files.
PROJECT_ELSEWHERE="$(stack_own_project_elsewhere "${COMPOSE_PROJECT:-openbot}" "$ROOT")"
if [ -n "$PROJECT_ELSEWHERE" ]; then
  red "Compose project '${COMPOSE_PROJECT:-openbot}' is the stack of another checkout, $PROJECT_ELSEWHERE, so this one left it alone."
  red "Name one of this checkout's own in COMPOSE_PROJECT_NAME, then run this script again."
  exit 1
fi
# Per-Bot computers on that network too, where the server can open them, or no supervisor at all.
if [ "$ONE_COMPUTER_EACH" = "true" ]; then
  COMPUTER_NETWORK="$(setting COMPUTER_NETWORK "${COMPOSE_PROJECT:-openbot}_default")"
  export COMPUTER_NETWORK
else
  export COMPUTER_SUPERVISOR_CONTAINER_URL=""
fi

# Health checks once a minute once a service is up, rather than every 5 or 10 seconds for as long as
# it runs, on an engine that can check fast while it starts (docker-compose.healthchecks.yml says
# why only there): Docker Engine 25 or newer, API 1.44. Not Podman, which takes the setting and
# ignores it. Laid over the project's own files, which are what Compose would read without
# COMPOSE_FILE; a COMPOSE_FILE that somebody set is theirs and left as it is.
engine_runs_start_interval() {
  local said api major minor
  said="$(docker version --format '{{.Server.APIVersion}}|{{.Server.Platform.Name}}|{{range .Server.Components}}{{.Name}},{{end}}' 2>/dev/null || true)"
  case "$said" in *[Pp]odman*) return 1 ;; esac
  api="${said%%|*}"
  major="${api%%.*}" minor="${api#*.}"
  case "$major$minor" in '' | *[!0-9]*) return 1 ;; esac
  [ "$major" -gt 1 ] || { [ "$major" -eq 1 ] && [ "$minor" -ge 44 ]; }
}
if [ -z "$(setting COMPOSE_FILE "")" ] && engine_runs_start_interval; then
  # Before the override file, so a health check somebody set there still wins.
  COMPOSE_FILE=docker-compose.yml:docker-compose.healthchecks.yml
  for override in docker-compose.override.yml docker-compose.override.yaml; do
    if [ -f "$ROOT/$override" ]; then COMPOSE_FILE="$COMPOSE_FILE:$override"; fi
  done
  export COMPOSE_FILE COMPOSE_PATH_SEPARATOR=":"
fi

info "1/4  Docker services"
# The database, and the versioned store artifacts are kept in (docker-compose.yml, object-storage).
SERVICES=(postgres object-storage)
if [ "$ONE_COMPUTER_EACH" = "true" ]; then
  SERVICES+=(supervisor)
fi
#
# Every selected Bot service, every run, whether or not it is already answering.
#
# This used to skip one that answered its health route, which sounds like an optimisation and is
# actually a correctness bug: answering says the process is alive, not that its environment still
# matches the deployment's. A skipped service is never handed to `docker compose up`, so compose
# never compares its configuration and never recreates it.
#
# Which is how a Bot ends up holding a secret this deployment no longer accepts. `AGENT_TOOL_TOKEN`
# is generated above and written to .env; if the container was answering, it kept the previous one,
# and every tool call it made was refused at the door. It returns nothing to its own model, and the
# model tells the person there were no results — a false negative delivered as an answer.
#
# `docker compose up -d` is declarative and does nothing for a service whose configuration has not
# changed, so naming them all costs a comparison and buys the guarantee that what is running is what
# this run configured.
SERVICES+=(agent-computer)
# The managed coworker is the LangGraph harness, on whichever provider BOT_PROVIDER names.
if [ "$EDITION" = "personal" ]; then
  info "  agent-langgraph-agui: skipped for the personal edition (its Bot runs in the server)"
else
  SERVICES+=(agent-langgraph-agui)
fi
# The TypeScript LangGraph engine, in every edition: new Bots run on it (see LANGGRAPH_TS_AG_UI_URL).
SERVICES+=(agent-langgraph-ts)

export SUPERVISOR_TOKEN COMPUTER_TOKEN
export COMPUTER_PORT LANGGRAPH_PORT LANGGRAPH_TS_PORT SUPERVISOR_PORT
# Quiet progress, because stdout is /dev/null while stderr is still the terminal. Seeing that
# terminal, newer Compose (v5 and later) picks its interactive build display and tries to draw it on
# stdout, and stops with "failed to get console: provided file is not a console". An environment
# variable rather than `--progress`, because a Compose too old to know the flag refuses it, and one
# too old to know the variable ignores it.
# The OpenBot images at OPENBOT_BACKEND_TAG, fetched on every start. `main` moves with every build,
# so a checkout of main runs the build that is current now, not a copy pulled weeks ago; a version
# tag never moves, so fetching it again only checks. Compose's own pull policy (`missing`) would keep
# whatever copy is here, so this pull asks for `always`. Offline, or with IMAGE_PULL_POLICY=never,
# the copies already on this machine are used.
if [ "${IMAGE_PULL_POLICY:-missing}" != never ]; then
  PULL=(server)
  if [ "$ONE_COMPUTER_EACH" = "true" ]; then
    PULL+=(supervisor)
  fi
  PULL+=(agent-computer)
  info "  OpenBot images: $OPENBOT_BACKEND_TAG"
  if ! IMAGE_PULL_POLICY=always COMPOSE_PROGRESS=quiet docker compose pull --quiet "${PULL[@]}" >"$LOGS/pull.log" 2>&1; then
    info "  Could not fetch the OpenBot images at $OPENBOT_BACKEND_TAG ($LOGS/pull.log). Using the copies on this machine."
  fi
fi
# `--build` for the Bots, which are built from this checkout. The server, computer and supervisor
# images were fetched above.
# Before a database is made with a password the server could not use.
database_password checkDatabasePassword || exit 1
if ! COMPOSE_PROGRESS=quiet docker compose up -d --build "${SERVICES[@]}" >/dev/null; then
  red "  The Docker services did not start. The OpenBot images are at $OPENBOT_BACKEND_TAG (backend-images.env)."
  exit 1
fi
# Set for a tool of somebody's own, whose connections would now be refused with nothing saying why.
if [ -n "$POSTGRES_PORT_SET" ] && ! docker compose port postgres 5432 2>/dev/null | grep ':[1-9]' >/dev/null; then
  info "  POSTGRES_PORT is set but has no effect: the database publishes no port. To publish one, see \"Connecting to the database\" in docs/configuration.md."
fi
# The artifacts bucket, made and versioned before the server starts, which it does below with
# `--no-deps` and so without the set-up `docker-compose.yml` makes it wait for. Run to its end here:
# it makes the bucket only if it is missing, and switches versioning on, every start.
if ! COMPOSE_PROGRESS=quiet docker compose run --rm object-storage-init >"$LOGS/object-storage.log" 2>&1; then
  red "  The artifacts store did not set up its bucket. Log: $LOGS/object-storage.log"
  exit 1
fi
# No migration step here: the server applies its own migrations when it starts, below.
#
# An earlier start ran `migrate` and `worker` as Compose services. Nothing here starts either
# now (docker-compose.yml says the server does that work), so a container of one is left over.
for retired in $(remove_retired_services); do
  info "  $retired: removed the container an earlier start left (the server does that work now)"
done
wait_for "http://localhost:$COMPUTER_PORT/health" "agent-computer"
if [ "$EDITION" != "personal" ]; then
  wait_for "http://127.0.0.1:$LANGGRAPH_PORT/health" "agent-langgraph-agui"
fi
wait_for "http://127.0.0.1:$LANGGRAPH_TS_PORT/health" "agent-langgraph-ts"

# Resolved at the top, where the default that .env deliberately does not carry is applied. Reading
# .env again here would have demanded the line be present in a file the comment above that default
# says must not contain it, which is how this came to refuse every fresh clone: `cp .env.example
# .env` leaves it commented out, so the grep matched nothing.
#
# It failed silently, too. Under `set -o pipefail` a grep that matches nothing fails its whole
# pipeline, and `set -e` then aborts the assignment before the check below could say why. The same
# grep survives inside `setting()` only because `local v="$(...)"` takes `local`'s own exit status
# and masks it. So: report what was resolved, and do not re-read the file.
# The fallback stays outside the expansion: inside "${VAR:-...}" bash reads an apostrophe as an opening
# quote, which swallowed the script up to the next one and ran the words in later comments.
MANAGED_ENDPOINT_LINE="none (the personal edition's Bot runs in the server)"
green "  managed coworker endpoint: ${MANAGED_AGENT_AG_UI_URL:-$MANAGED_ENDPOINT_LINE}"

# Automatic Learning collects nothing until a container is assigned. The server assigns this
# project's `openbot` container on its own once it exists, but on an older Intelligence the runtime
# key it holds cannot create one. A CopilotKit CLI login can, whether or not a project is
# selected here, and so can INTELLIGENCE_SERVICE_TOKEN on a local evaluation install, so make sure the
# container exists before the server looks. Never fatal and never interactive: one line, whatever
# happens, and with nothing that can create it the line says exactly what to run.
LEARNING_CONTAINER="$(setting CPK_INTELLIGENCE_LEARNING_CONTAINER_ID "")"
LEARNING_AUTO_ASSIGN="$(setting OPENBOT_LEARNING_AUTO_ASSIGN true)"
if [ -z "$LEARNING_CONTAINER" ] && [ "$LEARNING_AUTO_ASSIGN" != "false" ] \
   && [ "$LEARNING_AUTO_ASSIGN" != "0" ] && { [ -n "$(setting CPK_INTELLIGENCE_API_KEY "")" ] || [ -n "$(setting INTELLIGENCE_API_KEY "")" ]; }; then
  LEARNING_LINE="$(bun scripts/setup-learning.ts --non-interactive 2>>"$LOGS/learning-setup.log" | tail -1 || true)"
  info "  ${LEARNING_LINE:-Automatic Learning: the container check did not run. Log: $LOGS/learning-setup.log}"
fi

# The personal edition's own browser shows in the page, on the one computer its Bots run on, as in
# OpenBot Desktop: the server offers it there whenever OPENBOT_BROWSER_URL names no other.

info "2/4  Server"
# The server runs from the OpenBot server image, as a Compose service: it applies its migrations
# as it starts and does the scheduled work itself (firing routines, cleaning up unsent attachments,
# suspending idle computers). The app below is this checkout's, served by Vite with its `/api`
# proxied to the server's port.
#
# A server an earlier start ran on the host from source, still holding the port: stopped, with the
# routine worker that start ran beside it, so the container can have the port. Only a host `bun`
# that answers as OpenBot; anything else on the port is reported and left alone.
if [ -z "$(docker compose ps -q server 2>/dev/null)" ]; then
  SERVER_HOLDER="$(holder "$SERVER_PORT")"
  if [[ "$SERVER_HOLDER" == bun* ]] && identifies_as_openbot "$SERVER_PORT" server \
     && [ -n "$(port_pids_here "$SERVER_PORT" "$ROOT_REAL")" ]; then
    info "  server: stopping the one an earlier start ran on the host ($SERVER_HOLDER)"
    stop_server_processes_for_restart
    stop_matching_here "bun worker/src/index.ts" "$ROOT_REAL"
    sleep 1
  fi
  require_free_or_ours "$SERVER_PORT" server
fi

# The folder the server's sign-in file is mounted from, which Compose does not create (see
# docker-compose.yml). Empty unless somebody signs a model in with OAuth.
mkdir -p "$ROOT/.openbot"

# What the server is started with: `.env`, with whatever this environment sets winning over it, as it
# did when the server ran on the host and Bun read the two that way. Written to a private file for
# Compose, which reads it when it creates the container, and removed straight after.
SERVER_ENV="$(mktemp "${TMPDIR:-/tmp}/openbot-server-env.XXXXXX")"
trap 'rm -f "$SERVER_ENV"' EXIT
# `--no-env-file`: the file is the argument, and its own reading of the environment must not be
# `.env` loaded a second time behind it.
bun --no-env-file scripts/server-env.ts "$ROOT/.env" "$SERVER_ENV"
export OPENBOT_SERVER_ENV_FILE="$SERVER_ENV"

# Addresses on this machine, as the server's container reaches them. A loopback address in `.env`
# names the container itself in there, so each one that needs it gets a container address of its
# own, unless one is already set: `host.docker.internal`, which Compose maps to this machine.
in_container() {
  printf '%s' "$1" | sed -E 's#^([a-zA-Z][a-zA-Z0-9+.-]*://)(localhost|127\.0\.0\.1|\[::1\])([:/]|$)#\1host.docker.internal\3#'
}
for pair in OPENAI_BASE_URL:OPENAI_CONTAINER_BASE_URL \
            INTELLIGENCE_API_URL:INTELLIGENCE_CONTAINER_API_URL \
            INTELLIGENCE_GATEWAY_WS_URL:INTELLIGENCE_CONTAINER_GATEWAY_WS_URL \
            PICKED_HARNESS_URL:PICKED_HARNESS_CONTAINER_URL; do
  host_name="${pair%%:*}" container_name="${pair##*:}"
  if [ -z "$(setting "$container_name" "")" ] && [ -n "$(setting "$host_name" "")" ]; then
    export "$container_name=$(in_container "$(setting "$host_name" "")")"
  fi
done
# ONE ADDRESS, where it can be kept. With an Intelligence gateway on this machine the server can
# carry the gateway's socket itself, so the app dials OpenBot's own address and never the gateway's
# port (docker-compose.yml, INTELLIGENCE_GATEWAY_PROXY). It does only when `.env` or the environment
# names OPENBOT_PUBLIC_URL. The Recorder is not on the page, so it needs that socket as a whole
# address, and without a public URL the server has none to write: it is in a container, where a
# call from this machine does not arrive on loopback, so it cannot vouch for the name it was reached
# by. A recording would not save. So with no public URL the browser and the Recorder are given the
# gateway's own address, as before, which each computer relays (COMPUTER_LOOPBACK_RELAYS above).
# An Intelligence somewhere else is reached at its own address either way.
GATEWAY_WS_URL="$(setting INTELLIGENCE_GATEWAY_WS_URL "")"
if printf '%s' "$GATEWAY_WS_URL" | grep -E '^[a-zA-Z][a-zA-Z0-9+.-]*://(localhost|127\.0\.0\.1|\[::1\])([:/]|$)' >/dev/null \
   && [ -n "$(setting OPENBOT_PUBLIC_URL "")" ]; then
  export OPENBOT_GATEWAY_PROXY=on
  export OPENBOT_BROWSER_GATEWAY_WS_URL=""
else
  export OPENBOT_GATEWAY_PROXY=""
  export OPENBOT_BROWSER_GATEWAY_WS_URL="$GATEWAY_WS_URL"
fi
# An agent somebody registers on their own loopback is dialled on this machine, not in the container.
export OPENBOT_THIS_MACHINE_CONTAINER_HOST="${OPENBOT_THIS_MACHINE_CONTAINER_HOST:-host.docker.internal}"
# The app is this checkout's, on APP_PORT, so the server's own copy of it is published nowhere fixed.
export SERVER_APP_PORT=""

# Every run, like the services above: Compose recreates the containers when their settings or the
# image changed, and leaves them alone otherwise. A secret minted this run is a change it is told about.
RECREATE=()
if [ "$SECRETS_ROTATED" = "true" ]; then
  info "  a secret was generated this run, so the server is restarted to pick it up"
  RECREATE=(--force-recreate)
fi
# A server that refused to start last time writes why to .openbot/refusal and waits before trying
# again (docker-compose.yml). Started again now, with whatever was changed since, and the old
# sentence taken away so that only this start's refusal is read below.
if [ -s "$REFUSAL_FILE" ] || [ -n "$(server_refusal)" ]; then
  info "  the server refused to start last time, so it is made again with the settings as they are now"
  RECREATE=(--force-recreate)
fi
rm -f "$REFUSAL_FILE"
# Docker Desktop can refuse the server's container with "bind source path does not exist" for
# `.openbot`, a folder that is there. Compose mounts it strictly (create_host_path: false, see
# docker-compose.yml), and Docker Desktop's view of a folder in a checkout made where another was
# deleted can be stale until something resolves it; waiting does not put it right. A plain `-v`
# bind of the folder does, so on that refusal this makes one and starts the server again. Any other
# failure stops the start at once, as before.
start_server() {
  COMPOSE_PROGRESS=quiet docker compose up -d --no-deps ${RECREATE[@]+"${RECREATE[@]}"} server \
    >/dev/null 2>"$LOGS/server-start.log"
}
server_did_not_start() {
  cat "$LOGS/server-start.log" >&2
  red "  The server did not start from ghcr.io/copilotkit/openbot:$OPENBOT_BACKEND_TAG."
  red "  Log: docker compose logs server"
  exit 1
}
# Here and no earlier: a start that failed above leaves a server from before with the password it has.
database_password applyDatabasePassword || exit 1
if ! start_server; then
  if ! grep -q 'bind source path does not exist' "$LOGS/server-start.log"; then
    server_did_not_start
  fi
  info "  Docker did not see $ROOT/.openbot; showing it the folder and starting the server again"
  docker run --rm -v "$ROOT/.openbot:/openbot" --entrypoint true \
    "$(setting SERVER_IMAGE "ghcr.io/copilotkit/openbot:$OPENBOT_BACKEND_TAG")" >/dev/null 2>&1 || true
  start_server || server_did_not_start
fi
rm -f "$SERVER_ENV"
unset OPENBOT_SERVER_ENV_FILE
wait_for_openbot "$SERVER_PORT" server 90
# The server applies its migrations as it starts, so the tables they make are there once it is up.
# Asked for a little while, not once: nothing says its health check waits for the last migration.
has_table() {
  docker compose exec -T postgres \
    psql -U openbot -d openbot -tAc "select to_regclass('public.$1')" 2>/dev/null \
    | grep "^$1$" >/dev/null
}
for table in agent_profiles agent_preferences; do
  for _ in $(seq 1 30); do
    if has_table "$table"; then continue 2; fi
    # exact-wait: polls this machine's own Postgres container.
    sleep 2
  done
  red "  $table is missing. The server applies its migrations when it starts, and this one did not."
  red "  Log: docker compose logs server"
  exit 1
done
green "  coworker tables migrated"

info "3/4  Runtime health"
INFO="$(curl -fsS --max-time 8 -H "$INSTALL_TOKEN_HEADER" "http://localhost:$SERVER_PORT/api/copilotkit/info")"
# Read with Bun, which every run of this script already needs, rather than python3, which not every
# machine has. On Windows `python3` is usually the Microsoft Store alias, which prints "Python was not
# found" and exits 49, so the run stopped here with the server and worker up and the app never
# started.
# Nobody is signed in here, and the server lists Bots only to somebody working in an organization.
# So the list is checked where there is one person who is always signed in (the personal edition,
# or OPENBOT_SINGLE_USER), and where people sign in an empty list is what a healthy server answers.
if [ "$EDITION" = "personal" ] || [ "$(setting OPENBOT_SINGLE_USER "")" = "true" ]; then
  SINGLE_USER=true
else
  SINGLE_USER=false
fi
LISTS_BOTS="$SINGLE_USER"
bun run - "$INFO" "$LISTS_BOTS" <<'JS'
const info = JSON.parse(process.argv[2]);
const listsBots = process.argv[3] === "true";
const status = info.licenseStatus;
const agents = Object.keys(info.agents ?? {});
if (status !== "valid") {
  console.log(`\x1b[31m  licence is '${status}', not 'valid'.\x1b[0m`);
  console.log("\x1b[31m  Check CPK_INTELLIGENCE_API_KEY (or INTELLIGENCE_API_KEY): npx copilotkit@latest login && npx copilotkit@latest project select\x1b[0m");
  console.log("\x1b[31m  See README.md for Intelligence setup.\x1b[0m");
  process.exit(1);
}
if (listsBots && agents.length === 0) {
  console.log("\x1b[31m  No Bots registered.\x1b[0m");
  process.exit(1);
}
// A server that lists its Bots to nobody signed in still names them here, as it always has.
const bots = agents.length > 0 ? agents.join(", ") : "listed to people once they sign in";
console.log(`\x1b[32m  licence valid · mode ${info.mode} · Bots: ${bots}\x1b[0m`);
JS

info "4/4  App"
require_free_or_ours "$APP_PORT" app
if ! identifies_as_openbot "$APP_PORT" app; then
  (cd app && bun run dev --port "$APP_PORT" --strictPort) >"$LOGS/app.log" 2>&1 &
fi
wait_for_openbot "$APP_PORT" app

# Where people sign in, the app's own address. For one person, the address that lets a browser in:
# it leaves the browser the install's cookie and goes on to the app, and every page after it carries
# that cookie. The token itself, not a one-use code as OpenBot Desktop opens it with: the person opens
# this address in each of their browsers, whenever they get to it, and it is already in their `.env`.
READY_LINE="Ready. http://localhost:$APP_PORT"
if [ "$SINGLE_USER" = "true" ]; then
  READY_LINE="$READY_LINE/api/install/enter?token=$(url_encoded "$OPENBOT_INSTALL_TOKEN")&to=/"
fi

cat <<EOF

$(green "$READY_LINE")
EOF
if [ "$SINGLE_USER" = "true" ]; then
  info "  Open that address first in each browser: this OpenBot only admits requests carrying its install's token."
fi
cat <<EOF

Next steps:

  - Direct Bot chat:       http://localhost:$APP_PORT/bot
  - Bots:                  http://localhost:$APP_PORT/bots
  - Audit trail:           http://localhost:$APP_PORT/admin/audit
  - Boundaries/policy:     http://localhost:$APP_PORT/admin/boundaries
  - Setup docs:            README.md
  - Configuration docs:    docs/configuration.md

Try:

  1. Open /bot and ask: Open news.ycombinator.com and tell me the top story.
  2. Create a Bot in /bots and start a channel with it.
  3. Review browser/file actions in /admin/audit.
  4. Add a deny rule in /admin/boundaries, then retry the same action.

Logs: $LOGS (the app)
  The server: docker compose logs server
  Images: ghcr.io/copilotkit/openbot:$OPENBOT_BACKEND_TAG and the rest, from backend-images.env

Stop all of it: bash scripts/stop.sh
  The app, the server, the Docker services, and each Bot's computer, which compose
  does not own because the supervisor makes it. Pass --keep-computers to leave the browsers signed
  in. Nothing is deleted either way: the database, the files and the browser profiles are volumes.
EOF
