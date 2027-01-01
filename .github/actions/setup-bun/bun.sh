#!/usr/bin/env bash
# The Bun every CI job runs, pinned once: its version (package.json's packageManager, held equal by
# scripts/bun-pins.test.ts) and, for each runner, the release zip's address and SHA-256 (Bun's own
# SHASUMS256.txt for the release). Installed through .github/actions/cached-tool, so it comes from
# the Actions cache and is downloaded only on a miss.
#
#   bun.sh pin              prints this runner's version, url, sha256 and extract (to GITHUB_OUTPUT
#                           when it is set), for .github/actions/setup-bun to hand cached-tool
#   bun.sh where|install    runs cached-tool's tool.sh with this runner's pin, for an action another
#                           repository runs, which can't use this repository's actions by path
#   bun.sh link <dir>       puts bunx beside bun in <dir>, as Bun's installer and setup-bun do, and
#                           first on the PATH, except on Windows, a `bun` that installs again when a
#                           package arrives broken (bun-with-retry.sh)
#
# The runner is read from RUNNER_OS and RUNNER_ARCH (X64, ARM64), as Actions sets them.
set -euo pipefail

fail() {
  echo "::error title=setup-bun::$*" >&2
  exit 1
}

out() {
  echo "$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >>"$GITHUB_OUTPUT"; fi
}

VERSION=1.4.5

# x64 is Bun's build for CPUs with AVX2, which every hosted and Depot x64 runner has; setup-bun picks
# the same one there (src/utils.ts, getAvx2).
case "${RUNNER_OS:-}/${RUNNER_ARCH:-}" in
  Linux/X64)
    asset=bun-linux-x64
    sha256=94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb
    ;;
  Linux/ARM64)
    asset=bun-linux-aarch64
    sha256=18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84
    ;;
  macOS/ARM64)
    asset=bun-darwin-aarch64
    sha256=b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10
    ;;
  macOS/X64)
    asset=bun-darwin-x64
    sha256=a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd
    ;;
  Windows/X64)
    asset=bun-windows-x64
    sha256=815ab45ec7f549abf87e6869584b506eab088e24225683957b7e150b47d6de30
    ;;
  Windows/ARM64)
    asset=bun-windows-aarch64
    sha256=41f57d49c3c6811888d9633c569e40b4eb1f7e92b5e5336e3abd3af03187d77a
    ;;
  *) fail "no Bun $VERSION is pinned for runner '${RUNNER_OS:-}/${RUNNER_ARCH:-}'" ;;
esac
url="https://github.com/oven-sh/bun/releases/download/bun-v$VERSION/$asset.zip"
exe=bun
if [ "${RUNNER_OS:-}" = Windows ]; then exe=bun.exe; fi
extract="$asset/$exe"

case "${1:-}" in
  pin)
    out "version=$VERSION"
    out "url=$url"
    out "sha256=$sha256"
    out "extract=$extract"
    ;;
  where | install)
    tool="$(dirname "${BASH_SOURCE[0]}")/../cached-tool/tool.sh"
    if [ "$1" = where ]; then
      # cached-tool's own key (.github/actions/cached-tool/action.yml), so both share one entry.
      out "key=cached-tool-bun-$VERSION-$RUNNER_OS-$RUNNER_ARCH-$sha256"
    fi
    NAME=bun VERSION="$VERSION" URL="$url" SHA256="$sha256" EXTRACT="$extract" bash "$tool" "$1"
    # Where tool.sh puts it: RUNNER_TEMP/cached-tool/<name>-<version>/<extract>.
    if [ "$1" = install ]; then
      bash "${BASH_SOURCE[0]}" link "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/cached-tool/bun-$VERSION/$asset"
    fi
    ;;
  link)
    dir="${2:-}"
    [ -f "$dir/$exe" ] || fail "no $exe in '$dir'"
    if [ "${RUNNER_OS:-}" = Windows ]; then
      cp "$dir/bun.exe" "$dir/bunx.exe"
    else
      ln -sf bun "$dir/bunx"
    fi
    # In a folder of its own, so the real bun stays where it is. GITHUB_PATH's last line comes first.
    # A container is handed the real one: `bun -p process.execPath`, not `command -v bun`.
    # Not on Windows, whose installs so run once: every step shares one PATH, and PowerShell would
    # take the script before bun.exe, fail to run it, and pass the step with nothing run.
    if [ "${RUNNER_OS:-}" != Windows ]; then
      mkdir -p "$dir/retry"
      cp "$(dirname "${BASH_SOURCE[0]}")/bun-with-retry.sh" "$dir/retry/bun"
      chmod +x "$dir/retry/bun"
      if [ -n "${GITHUB_PATH:-}" ]; then echo "$dir/retry" >>"$GITHUB_PATH"; fi
    fi
    echo "Bun $("$dir/$exe" --version) in $dir, with bunx."
    ;;
  *) fail "usage: bun.sh pin|where|install|link <dir>" ;;
esac
