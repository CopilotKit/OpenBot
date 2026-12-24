# What a local stack owns: its slot, and from it its ports; its name, which its Compose project,
# containers, volumes, image tags and Bot computers carry; and its addresses.
#
# Sourced, after require-bash.sh. Not executable and not a script anybody runs. The same file is in
# the public OpenBot repository (scripts/stack-own.sh) and in the server's repository:
# both repositories' stacks share one machine and one register of slots, so the two copies must stay
# the same. Change both together.
#
# WHY. Many checkouts of OpenBot run on one machine at once: a developer's main checkout, and a
# worktree for every builder and every session. Each start used fixed shared ports (3010, 3001, 5432,
# ...) and a fixed Compose project, and stopping found what to stop by port, by command line or by
# label, all of them machine-wide. So one worktree starting its stack took over or stopped another's
# server mid-test. A local stack now starts, reuses and stops only what is its own.
#
# THE SLOT. Each checkout leases a slot, by its directory, from a register on this machine
# (OPENBOT_STACK_SLOTS_DIR, by default ~/.local/state/openbot/stack-slots), and keeps it while its
# directory exists. Slot 0 is the default ports, 3010 and the rest, and it is the main checkout's
# (`git worktree`'s first): a developer with one checkout sees nothing change. A linked worktree takes
# the lowest free slot from 1, whose ports are a block of its own (10000 + 100 x slot, the way
# Conductor gives every workspace a block of ten). A slot is free when nobody holds it, when its
# holder's directory is gone, or when its holder has not started for six hours and nothing listens
# on its ports. Anything that is not a git checkout (a release unpacked from an archive) is slot 0,
# as it always was, and leases nothing.
#
# THE NAME. The main checkout keeps the name it always had, so its database and its signed-in
# browsers are where they were. A linked worktree is `<name>-<folder>-<hash of its path>`, so no two
# directories share one.
#
# THE ADDRESSES. A worktree's `.env` is usually the main checkout's, copied, so its SERVER_PORT=3001
# and DATABASE_URL=...localhost:5432 name the main checkout's stack. Off slot 0, a `.env` port that
# is only a default gives way to the slot's, and an address on this machine at a default port is
# moved to the slot's port for the same service.

# The directory a checkout is, with every link resolved, so one checkout has one name however it is
# reached (/tmp and /private/tmp on macOS).
stack_own_root() {
  (cd "$1" 2>/dev/null && pwd -P)
}

# What kind of checkout a directory is: `main` (a repository's own working tree), `linked` (a
# `git worktree add` one), or `none` (not the top of a git checkout).
stack_own_checkout() {
  local root="$1" top dir common
  top="$(git -C "$root" rev-parse --show-toplevel 2>/dev/null)" || { printf 'none'; return 0; }
  if [ "$(stack_own_root "$top")" != "$(stack_own_root "$root")" ]; then
    printf 'none'
    return 0
  fi
  dir="$(git -C "$root" rev-parse --absolute-git-dir 2>/dev/null)" || { printf 'none'; return 0; }
  common="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" \
    || { printf 'none'; return 0; }
  if [ "$(stack_own_root "$dir")" = "$(stack_own_root "$common")" ]; then
    printf 'main'
  else
    printf 'linked'
  fi
}

stack_own_slots_dir() {
  printf '%s' "${OPENBOT_STACK_SLOTS_DIR:-${XDG_STATE_HOME:-${HOME:-/tmp}/.local/state}/openbot/stack-slots}"
}

# Whether anything listens on a TCP port on this machine. Without lsof (Git Bash on Windows), nothing
# is known to, and a slot is judged by its holder's directory alone.
stack_own_listening() {
  command -v lsof >/dev/null 2>&1 || return 1
  [ -n "$(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null || true)" ]
}

# One port of a slot: `stack_own_port <slot> <app|server|computer|browser|langgraph|langgraph_ts|
# supervisor|postgres>`. Slot 0 is the defaults every script and document names.
stack_own_port() {
  local slot="$1" name="$2" offset
  if [ "$slot" = 0 ]; then
    case "$name" in
      server) printf '3001' ;;
      app) printf '3010' ;;
      computer) printf '4100' ;;
      browser) printf '4101' ;;
      langgraph) printf '4201' ;;
      langgraph_ts) printf '4215' ;;
      supervisor) printf '4500' ;;
      postgres) printf '5432' ;;
      *) return 1 ;;
    esac
    return 0
  fi
  case "$name" in
    server) offset=1 ;;
    app) offset=10 ;;
    computer) offset=20 ;;
    browser) offset=21 ;;
    langgraph) offset=30 ;;
    langgraph_ts) offset=31 ;;
    supervisor) offset=40 ;;
    postgres) offset=50 ;;
    *) return 1 ;;
  esac
  printf '%s' "$((10000 + slot * 100 + offset))"
}

# The ports that say a slot's stack is running: a dev stack's app, server and database; an
# end-to-end run's (the end-to-end run, 20xxx plus 1000 per slot).
stack_own_probe_ports() {
  local kind="$1" slot="$2"
  case "$kind" in
    local) printf '%s %s %s' "$(stack_own_port "$slot" app)" "$(stack_own_port "$slot" server)" "$(stack_own_port "$slot" postgres)" ;;
    e2e) printf '%s %s %s' "$((20001 + slot * 1000))" "$((20010 + slot * 1000))" "$((20432 + slot * 1000))" ;;
  esac
}

stack_own_slot_in_use() {
  local port
  for port in $(stack_own_probe_ports "$1" "$2"); do
    stack_own_listening "$port" && return 0
  done
  return 1
}

# The slot a checkout holds for a kind of stack (`local`, `e2e`), leasing one if it holds none:
#   stack_own_slot <kind> <root> <first slot> <last slot>
# Prints the slot. Fails, printing nothing, when every slot is held.
stack_own_slot() {
  local kind="$1" root="$2" first="$3" last="$4" dir lock lease holder n tries=0 found=""
  root="$(stack_own_root "$root")" || return 1
  dir="$(stack_own_slots_dir)/$kind"
  mkdir -p "$dir" || return 1
  lock="$dir/.lock"
  # One lease at a time on the machine: `mkdir` either makes the lock or finds it made. A lock older
  # than a minute is one a start left as it died.
  until mkdir "$lock" 2>/dev/null; do
    if [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
      rmdir "$lock" 2>/dev/null || true
      continue
    fi
    tries=$((tries + 1))
    [ "$tries" -lt 400 ] || return 1
    # exact-wait: a lock directory on this machine only.
    sleep 0.05
  done
  # The slot this checkout already holds.
  for lease in "$dir"/[0-9]*; do
    [ -f "$lease" ] || continue
    if [ "$(cat "$lease" 2>/dev/null)" = "$root" ]; then
      found="${lease##*/}"
      break
    fi
  done
  if [ -z "$found" ]; then
    for n in $(seq "$first" "$last"); do
      lease="$dir/$n"
      if [ -f "$lease" ]; then
        holder="$(cat "$lease" 2>/dev/null)"
        if [ -d "$holder" ]; then
          # Held by a checkout that is still there: free only when it has not started for six hours
          # and nothing listens on the slot's ports.
          [ -n "$(find "$lease" -maxdepth 0 -mmin +360 2>/dev/null)" ] || continue
          stack_own_slot_in_use "$kind" "$n" && continue
        fi
      elif [ "$n" != 0 ] && stack_own_slot_in_use "$kind" "$n"; then
        # Nobody's lease, but something listens there (OpenBot Desktop, a stack started before
        # slots): not this checkout's to take.
        continue
      fi
      printf '%s\n' "$root" > "$lease"
      found="$n"
      break
    done
  fi
  [ -z "$found" ] || touch "$dir/$found"
  rmdir "$lock" 2>/dev/null || true
  [ -n "$found" ] || return 1
  printf '%s' "$found"
}

# The slot a local stack (`bun run stack`, scripts/start.sh) runs on. A main checkout asks for slot
# 0 first; a linked worktree never takes it, so the main checkout always finds it free.
#   stack_own_local_slot <root> <checkout kind>
stack_own_local_slot() {
  case "$2" in
    none) printf '0' ;;
    main) stack_own_slot local "$1" 0 99 ;;
    *) stack_own_slot local "$1" 1 99 ;;
  esac
}

# A name of this checkout's own, for its Compose project, image tags and Bot computers:
#   stack_own_name <the name a main checkout keeps> <root> <checkout kind>
# The main checkout and anything not a checkout keep the name they always had. A linked worktree
# adds its folder's name and a hash of its path, in what Compose accepts: lowercase letters, digits,
# `-` and `_`.
stack_own_name() {
  local name="$1" root="$2" kind="$3" folder hash
  if [ "$kind" != linked ]; then
    printf '%s' "$name"
    return 0
  fi
  folder="$(basename "$root" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_-' '-' | sed -e 's/^-*//' -e 's/-*$//' | cut -c1-24)"
  hash="$(printf '%s' "$(stack_own_root "$root")" | cksum | awk '{ printf "%06x", $1 % 16777216 }')"
  printf '%s-%s%s' "$name" "${folder:+$folder-}" "$hash"
}

# A port setting: what the environment says, then what `.env` says, then the slot's.
#   stack_own_port_setting <from the environment> <from .env> <slot> <port name>
# On a slot other than 0, a `.env` line holding slot 0's own default (the template's SERVER_PORT=3001,
# or a `.env` copied from the main checkout) is that default and not a choice, so the slot's port wins.
stack_own_port_setting() {
  local environment="$1" file="$2" slot="$3" name="$4"
  if [ -n "$environment" ]; then
    printf '%s' "$environment"
  elif [ -n "$file" ] && { [ "$slot" = 0 ] || [ "$file" != "$(stack_own_port 0 "$name")" ]; }; then
    printf '%s' "$file"
  else
    stack_own_port "$slot" "$name"
  fi
}

# A value with every address on this machine that names one of slot 0's ports moved to the slot's
# port for the same service: `postgres://openbot:openbot@localhost:5432/openbot` on slot 3 is
# `postgres://openbot:openbot@localhost:10350/openbot`. Anything else in it is left as it is.
#   stack_own_moved <value> <slot>
stack_own_moved() {
  local value="$1" slot="$2" name from to
  if [ "$slot" != 0 ]; then
    for name in server app computer browser langgraph langgraph_ts supervisor postgres; do
      from="$(stack_own_port 0 "$name")"
      to="$(stack_own_port "$slot" "$name")"
      value="$(printf '%s' "$value" | sed -E "s#(://([^@/,]*@)?(localhost|127\\.0\\.0\\.1|\\[::1\\]|host\\.docker\\.internal)):$from([/,]|\$)#\\1:$to\\4#g")"
    done
  fi
  printf '%s' "$value"
}

# Each `.env` setting that names one of this machine's services on slot 0's ports, moved to the
# slot's: `NAME<TAB>moved value`, one a line. On a worktree's slot those are the main checkout's
# database, app and computer (a .env copied from there, or the template's own
# DATABASE_URL=...localhost:5432), so a script exports the moved value for each the environment
# does not set, and its stack never reaches another's services. Nothing on slot 0.
#   stack_own_moved_settings <.env> <slot>
stack_own_moved_settings() {
  local file="$1" slot="$2" line name value moved
  [ "$slot" != 0 ] && [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    name="${BASH_REMATCH[1]}"
    value="$(printf '%s' "${BASH_REMATCH[2]}" | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/")"
    moved="$(stack_own_moved "$value" "$slot")"
    [ "$moved" = "$value" ] || printf '%s\t%s\n' "$name" "$moved"
  done < "$file"
}

# Export what stack_own_moved_settings prints, for each setting the environment does not set. A
# later line for the same setting wins, as it does when the file is read.
#   stack_own_export_moved <.env> <slot>
stack_own_export_moved() {
  local name value ours=" "
  while IFS=$'\t' read -r name value; do
    [ -n "$name" ] || continue
    if [ -z "${!name:-}" ] || [[ "$ours" == *" $name "* ]]; then
      export "$name=$value"
      ours="$ours$name "
    fi
  done < <(stack_own_moved_settings "$1" "$2")
}

# The directory another checkout started a Compose project from, when one did, or nothing. Compose
# writes the directory it ran from on every container it makes
# (`com.docker.compose.project.working_dir`). A directory that is gone is no checkout's any more.
#   stack_own_project_elsewhere <project> <root>
stack_own_project_elsewhere() {
  local project="$1" root other
  root="$(stack_own_root "$2")"
  while IFS= read -r other; do
    [ -n "$other" ] || continue
    [ -d "$other" ] || continue
    if [ "$(stack_own_root "$other")" != "$root" ]; then
      printf '%s' "$other"
      return 0
    fi
  done < <(docker ps -a --filter "label=com.docker.compose.project=$project" \
             --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | sort -u)
  return 0
}
