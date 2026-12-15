#!/usr/bin/env bash
# Checks that a built OpenBot.app is an app for one architecture: every Mach-O file in it (the app,
# its frameworks, the bundled Node runtime, every native module of the Intelligence CLI and the
# 1Password helper) carries that architecture, as `lipo -archs` reports it.
#
# Both Mac installers are built on the Apple silicon runner, the Intel one with
# `--target x86_64-apple-darwin` (desktop/scripts/signed-build.ts). A step that quietly used the
# runner's own architecture, such as npm picking a native module for the machine it runs on, gives
# an Intel app that installs and then fails on every Intel Mac. This is where that stops the build.
#
# One exception: a package that ships a copy for each architecture and picks one at run time, such
# as `dist/macos/arm64/` beside `dist/macos/x64/`. A file in a folder named for another architecture
# is accepted when the same folder named for this architecture is beside it.
#
# Usage: verify-mac-arch.sh <OpenBot.app> <x86_64|arm64>
# Prints every Mach-O file with its architectures. With ROSETTA_CHECK=1 the app's 1Password helper
# is also started once and asked `{"op":"hello"}`, which it must answer: natively when the app is
# this Mac's architecture, and under Rosetta when it is x86_64 on an Apple silicon Mac that has
# Rosetta. In that case the app's Node runtime is also started under it, once, to show it runs.
set -euo pipefail

app="${1:?the .app}"
arch="${2:?x86_64 or arm64}"
case "$arch" in
  x86_64)
    own=(x86_64 x64 amd64)
    others=(arm64 aarch64)
    ;;
  arm64)
    own=(arm64 aarch64)
    others=(x86_64 x64 amd64)
    ;;
  *)
    echo "::error::The architecture must be x86_64 or arm64, got '$arch'." >&2
    exit 1
    ;;
esac
if [ ! -d "$app/Contents" ]; then
  echo "::error::$app is not an app bundle." >&2
  exit 1
fi

# Whether `file`, inside the app, sits in a folder named for another architecture that has a twin
# named for this one beside it. The folder's name may hold the architecture as one of its parts, as
# in `darwin-arm64`, whose twin is `darwin-x64`.
has_own_twin() {
  local dir
  dir="$(dirname "$1")"
  while [ "${#dir}" -gt "${#app}" ]; do
    local name parent other mine twin
    name="$(basename "$dir")"
    parent="$(dirname "$dir")"
    for other in "${others[@]}"; do
      if [[ "$name" =~ ^(.*[-_.])?${other}([-_.].*)?$ ]]; then
        for mine in "${own[@]}"; do
          twin="${BASH_REMATCH[1]}${mine}${BASH_REMATCH[2]}"
          if [ -d "$parent/$twin" ]; then
            return 0
          fi
        done
      fi
    done
    dir="$parent"
  done
  return 1
}

checked=0
twins=0
wrong=()
# One `file` for every file in the app, not one per file: the CLI's node_modules are thousands of
# files. `-0` ends each name with a NUL, then ": <description>" and a newline.
while IFS= read -r -d '' file && IFS= read -r kind; do
  case "$kind" in
    *Mach-O*) ;;
    *) continue ;;
  esac
  archs="$(lipo -archs "$file" 2>/dev/null || true)"
  printf '%-14s %s\n' "${archs:-unknown}" "${file#"$app"/}"
  checked=$((checked + 1))
  if [[ " $archs " == *" $arch "* ]]; then
    continue
  fi
  if has_own_twin "$file"; then
    twins=$((twins + 1))
    continue
  fi
  wrong+=("${file#"$app"/} ($archs)")
done < <(find "$app" -type f -exec file -0 -N {} +)

if [ "$checked" -eq 0 ]; then
  echo "::error::$app holds no Mach-O file." >&2
  exit 1
fi
if [ "${#wrong[@]}" -gt 0 ]; then
  for entry in "${wrong[@]}"; do
    echo "::error::Not built for $arch: $entry" >&2
  done
  exit 1
fi

# The app's own executable, the bundled runtime and the 1Password helper are run directly, never
# chosen from per-architecture copies at run time, so each must be this architecture, not only beside
# one. For the helper this is defence in depth: the loop above already refuses it, as it sits in no
# folder named for an architecture.
main="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
for required in "Contents/MacOS/$main" Contents/Resources/cli-bundle/runtime/node \
  Contents/Resources/onepassword-helper/openbot-1password; do
  if [ -f "$app/$required" ] && [[ " $(lipo -archs "$app/$required") " != *" $arch "* ]]; then
    echo "::error::$required is not built for $arch." >&2
    exit 1
  fi
done

helper="$app/Contents/Resources/onepassword-helper/openbot-1password"

# Starts the 1Password helper once, `$2...` before its path (nothing, or `arch -x86_64`), and fails
# unless it answers `{"op":"hello"}`, which asks 1Password nothing. Starting is all this shows. That
# the helper lists and resolves through 1Password must be checked on a real Mac of this architecture
# before release. It gets HELPER_START_SECONDS (30) to answer and is then killed with SIGKILL, so a
# helper that never reads or never exits cannot hang the job. An alarm alone is not enough: the helper
# is a Go program, and Go ignores SIGALRM. What it writes to stderr goes into the error.
start_helper() {
  local how="$1"
  shift
  local seconds="${HELPER_START_SECONDS:-30}" work answer said status
  work="$(mktemp -d)"
  answer="$(
    {
      printf '{"op":"hello"}\n' |
        perl -e '
          $s = shift;
          defined($pid = fork) or die "could not start $ARGV[-1]: $!\n";
          $pid or exec @ARGV or die "could not start $ARGV[-1]: $!\n";
          $SIG{ALRM} = sub { kill "KILL", $pid; waitpid $pid, 0; exit 142 };
          alarm $s;
          waitpid $pid, 0;
          exit(($? & 127) ? 128 + ($? & 127) : $? >> 8);
        ' "$seconds" "$@" "$helper" 2>"$work/stderr"
      echo "$?" >"$work/status"
    } | head -n 1
  )" || true
  said="$(tr '\n' ' ' <"$work/stderr" | sed 's/ *$//')"
  status="$(cat "$work/status" 2>/dev/null || true)"
  rm -rf "$work"
  # The app speaks protocol 1 (protocol::PROTOCOL in src-tauri/src/onepassword/protocol.rs), and
  # refuses a helper that answers with any other.
  if [[ "$answer" == '{"ok":{"protocol":'* ]] &&
    ! [[ "$answer" =~ ^\{\"ok\":\{\"protocol\":1[,}] ]]; then
    echo "::error::The bundled 1Password helper did not answer hello with protocol 1 $how: $answer" >&2
    exit 1
  fi
  if [[ "$answer" != '{"ok":{"protocol":'* ]]; then
    local late=""
    # 142 is 128 plus SIGALRM: the time ran out and the helper was killed.
    if [ "$status" = 142 ]; then
      late=" within $seconds s"
    fi
    echo "::error::The bundled 1Password helper did not answer hello $how$late: ${answer:-nothing}${said:+ (it said: $said)}" >&2
    exit 1
  fi
  echo "The bundled 1Password helper runs as $arch $how and answered hello: $answer"
}

if [ "${ROSETTA_CHECK:-}" = 1 ] && [ "$arch" = x86_64 ] && [ "$(uname -m)" = arm64 ]; then
  node="$app/Contents/Resources/cli-bundle/runtime/node"
  if [ -f "$node" ] && arch -x86_64 /usr/bin/true 2>/dev/null; then
    echo "The bundled Node runs as x86_64: $(arch -x86_64 "$node" --version)"
  else
    echo "Rosetta is not available here, so the bundled Node was not started."
  fi
  if [ -f "$helper" ] && arch -x86_64 /usr/bin/true 2>/dev/null; then
    start_helper "under Rosetta" arch -x86_64
  elif [ -f "$helper" ]; then
    # The check was asked for, so its absence is said where the job's summary shows it.
    echo "::warning::Rosetta is not available here, so the bundled 1Password helper was not started."
  fi
elif [ "${ROSETTA_CHECK:-}" = 1 ] && [ "$arch" = "$(uname -m)" ] && [ -f "$helper" ]; then
  start_helper natively
fi

echo "$((checked - twins)) of the $checked Mach-O files in $app carry $arch; the other $twins are another architecture's copies, each beside its $arch twin."
