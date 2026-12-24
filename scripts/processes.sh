# Find and stop this stack's own processes, for `start.sh` and `stop.sh`.
#
# Sourced by both, after `require-bash.sh`. Not executable and not a script anybody runs.
#
# Both scripts ask two questions. What is listening on a port: `lsof`. Is one of our background
# processes running: `pgrep -f`, and stop it with `pkill -f`. Git Bash on Windows has none of the
# three, and its `ps` cannot see a native process's arguments, so there every answer came back empty
# and every failure was silent. `stop.sh` said the app and server were "not running" and left them
# up. `start.sh` could not see a port held by something else. It also started another routine worker
# on every rerun, and then reported that the one it had just started "did not stay up".
#
# WHERE THE TOOL EXISTS, IT IS CALLED EXACTLY AS BEFORE. Only where it is missing on Windows does the
# question go to PowerShell, which ships with Windows. Its answers are Windows process ids, which Git
# Bash's `kill` does not accept, so stopping those goes through PowerShell as well.
#
# The port, pattern and ids reach PowerShell through the environment rather than on its command
# line, so a search for a pattern never finds the PowerShell process doing the searching, the way
# `pgrep -f` leaves itself out.

# `type -P` rather than `command -v`: only a program on PATH counts, not a shell function or alias of
# the same name that happens to be defined.
openbot_windows_without() {
  [ "${OS:-}" = "Windows_NT" ] && ! type -P "$1" >/dev/null 2>&1
}

# PowerShell writes CRLF. A trailing `\r` would make an empty answer non-empty and a pid unusable.
openbot_powershell() {
  powershell.exe -NoProfile -NonInteractive -Command "$1" 2>/dev/null | tr -d '\r' || true
}

# What is listening on a TCP port, as "name (address)", or nothing when the port is free.
holder() {
  if openbot_windows_without lsof; then
    OPENBOT_PORT="$1" openbot_powershell '
      Get-NetTCPConnection -State Listen -LocalPort $env:OPENBOT_PORT -ErrorAction SilentlyContinue |
        Select-Object -First 1 |
        ForEach-Object { "{0} ({1}:{2})" -f (Get-Process -Id $_.OwningProcess).ProcessName, $_.LocalAddress, $_.LocalPort }'
    return 0
  fi
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -Fcn 2>/dev/null | awk '/^c/{c=substr($0,2)} /^n/{print c" ("substr($0,2)")"; exit}' || true
}

# The ids of whatever is listening on a TCP port, one per line.
port_pids() {
  if openbot_windows_without lsof; then
    OPENBOT_PORT="$1" openbot_powershell '
      Get-NetTCPConnection -State Listen -LocalPort $env:OPENBOT_PORT -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique'
    return 0
  fi
  lsof -t -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null || true
}

# `kill [-9] <pids>`, for ids from `port_pids`. Windows has no SIGTERM to send a console process, so
# there both forms stop it outright. A stopped process takes a moment to go, so this waits for it,
# up to five seconds, rather than let the next check see it still there.
kill_pids() {
  if openbot_windows_without lsof; then
    OPENBOT_PIDS="$*" openbot_powershell '
      $ids = @($env:OPENBOT_PIDS -split " " | Where-Object { $_ -match "^[0-9]+$" })
      if ($ids) {
        Stop-Process -Force -Id $ids -ErrorAction SilentlyContinue
        Wait-Process -Id $ids -Timeout 5 -ErrorAction SilentlyContinue
      }' >/dev/null
    return 0
  fi
  kill "$@" 2>/dev/null || true
}

# The ids of processes whose command line is the pattern, such as `bun worker/src/index.ts`, and when
# asked, stopped and waited for as `kill_pids` does. Windows records the executable as a path,
# `C:\...\bun.exe` and sometimes quoted, so the first word is matched against the process name and
# the rest against its command line.
openbot_windows_matching() {
  OPENBOT_PATTERN="$1" OPENBOT_STOP="${2:-}" openbot_powershell '
    $name, $rest = $env:OPENBOT_PATTERN -split " ", 2
    $ids = @(Get-CimInstance Win32_Process |
      Where-Object { $_.Name -eq "$name.exe" -and $_.CommandLine -and $_.CommandLine.Contains(" $rest") } |
      ForEach-Object { $_.ProcessId })
    if ($ids -and $env:OPENBOT_STOP) {
      Stop-Process -Force -Id $ids -ErrorAction SilentlyContinue
      Wait-Process -Id $ids -Timeout 5 -ErrorAction SilentlyContinue
    }
    $ids'
}

# `pgrep -f <pattern>`: true when such a process is running.
running() {
  if openbot_windows_without pgrep; then
    [ -n "$(openbot_windows_matching "$1")" ]
    return
  fi
  pgrep -f "$1" >/dev/null 2>&1
}

# `pkill -f <pattern>`.
stop_matching() {
  if openbot_windows_without pkill; then
    openbot_windows_matching "$1" stop >/dev/null
    return 0
  fi
  pkill -f "$1" >/dev/null 2>&1 || true
}

# Match a host worker only in this checkout. Other local installations may use the same argv.
# Unknown ownership refuses startup; a worker disappearing during inspection is harmless.
# Windows keeps its existing process discovery; host updates there remain unsupported.
running_here() {
  local pattern="$1" root="$2" pids pid cwd path status found=false
  if openbot_windows_without pgrep || openbot_windows_without lsof; then
    running "$pattern"
    return
  fi
  if pids="$(pgrep -f "$pattern")"; then
    :
  else
    status=$?
    if [ "$status" -ne 1 ]; then
      printf '%s\n' "Could not discover host worker processes" >&2
      return 2
    fi
  fi
  for pid in $pids; do
    if ! cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null)"; then
      if kill -0 "$pid" 2>/dev/null; then
        printf '%s\n' "Could not establish host worker ownership (pid $pid)" >&2
        return 2
      fi
      continue
    fi
    path="$(printf '%s\n' "$cwd" | sed -n 's/^n//p')"
    case "$path" in
      *$'\n'*) printf '%s\n' "Could not establish host worker ownership (pid $pid)" >&2; return 2 ;;
      /*) ;;
      *) printf '%s\n' "Could not establish host worker ownership (pid $pid)" >&2; return 2 ;;
    esac
    if [ "$path" = "$root" ]; then found=true; fi
  done
  [ "$found" = true ]
}

# ONLY THIS CHECKOUT'S. Many checkouts of OpenBot run on one machine at once (a main checkout and a
# worktree for every builder), each with the same command lines and, before slots
# (scripts/stack-own.sh), the same ports. A process is this checkout's when it runs from inside it:
# its working directory is the checkout or a folder in it, as the app's (`app/`) and a host
# server's (`server/`) are. `root` is the checkout as `pwd -P` gives it, as lsof reports a directory.
#
# Git Bash on Windows cannot see another process's working directory, so there every process counts
# as this checkout's, as it did before.
pid_here() {
  local pid="$1" root="$2" cwd
  if openbot_windows_without lsof; then
    return 0
  fi
  if type -P lsof >/dev/null 2>&1; then
    cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)"
  else
    # A Linux without lsof: the kernel says it.
    cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
  fi
  [ -n "$cwd" ] || return 1
  case "$cwd/" in
    "$root"/*) return 0 ;;
  esac
  return 1
}

# The ids of whatever listens on a TCP port that are this checkout's, one per line.
port_pids_here() {
  local pid
  for pid in $(port_pids "$1"); do
    if pid_here "$pid" "$2"; then printf '%s\n' "$pid"; fi
  done
}

# The working directory of whatever listens on a TCP port, for saying whose it is.
port_holder_directory() {
  local pid
  openbot_windows_without lsof && return 0
  pid="$(port_pids "$1" | head -1)"
  [ -n "$pid" ] || return 0
  lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1
}

# `stop_matching`, for this checkout's processes alone: a server or worker another checkout runs
# from the same command line is left running.
stop_matching_here() {
  local pattern="$1" root="$2" pid pids="" waited=0
  if openbot_windows_without pgrep || openbot_windows_without lsof; then
    stop_matching "$pattern"
    return 0
  fi
  for pid in $(pgrep -f "$pattern" 2>/dev/null || true); do
    if pid_here "$pid" "$root"; then pids="$pids $pid"; fi
  done
  [ -n "$pids" ] || return 0
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null || true
  while [ "$waited" -lt 20 ] && any_alive $pids; do
    # exact-wait: waits for this machine's own processes to exit.
    sleep 0.25
    waited=$((waited + 1))
  done
  any_alive $pids || return 0
  # shellcheck disable=SC2086
  kill -9 $pids 2>/dev/null || true
}

# Whether any of these processes is still running.
any_alive() {
  local pid
  for pid in "$@"; do
    kill -0 "$pid" 2>/dev/null && return 0
  done
  return 1
}

# `running`, for this checkout's processes alone.
running_matching_here() {
  local pattern="$1" root="$2" pid
  if openbot_windows_without pgrep || openbot_windows_without lsof; then
    running "$pattern"
    return
  fi
  for pid in $(pgrep -f "$pattern" 2>/dev/null || true); do
    pid_here "$pid" "$root" && return 0
  done
  return 1
}

# Remove the containers an earlier start made for `migrate` and `worker`, and print each name
# removed.
#
# Both ran as Compose services until the server took the work over: it applies its migrations when
# it starts and does the scheduled work itself. docker-compose.yml says so on one top-level line,
# `x-openbot-scheduled-work: server`, and nothing in this checkout starts either service (the file
# still defines both for one release, for an OpenBot Desktop app from the release before). So a
# container of either is one an earlier start left, where an old routine worker would go on sweeping
# beside the server.
#
# Only this checkout's Compose project, by the labels Compose itself put on the container, and only
# these two services, so no other project's container can match. A docker-compose.yml without that
# line is an earlier release's, which uses whichever of the two it defines: those are left alone.
# `docker rm` without `-v`: no volume is touched.
remove_retired_services() {
  local file project service ids
  file="${ROOT:-.}/docker-compose.yml"
  [ -f "$file" ] || return 0
  project="$(docker compose config 2>/dev/null | sed -n 's/^name: *//p' | head -1 | tr -d "\"'\r" || true)"
  [ -n "$project" ] || return 0
  for service in migrate worker; do
    if ! grep -qE '^x-openbot-scheduled-work: server[[:space:]]*(#.*)?$' "$file" \
       && grep -qE "^  $service:" "$file"; then
      continue
    fi
    ids="$(docker ps -aq \
      --filter "label=com.docker.compose.project=$project" \
      --filter "label=com.docker.compose.service=$service" 2>/dev/null | tr -d '\r' || true)"
    [ -n "$ids" ] || continue
    # shellcheck disable=SC2086
    docker rm -f $ids >/dev/null 2>&1 || continue
    printf '%s\n' "$service"
  done
}
