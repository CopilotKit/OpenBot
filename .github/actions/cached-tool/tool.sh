#!/usr/bin/env bash
# The work of .github/actions/cached-tool, run by its steps (and by scripts/ci-tool-cache.test.ts):
#
#   tool.sh where     prints the folder this tool's download is kept in, the one the Actions cache
#                     restores and saves (cache_dir=...), to GITHUB_OUTPUT when it is set.
#   tool.sh install   puts the tool in place: the pinned file from that folder when the cache
#                     restored it and it matches its SHA-256, downloaded otherwise (and checked),
#                     then the tool itself under RUNNER_TEMP, on the PATH. Prints downloaded=true
#                     when it had to download, so the action saves the folder for the next run.
#
# Read from the environment: NAME, VERSION, URL, SHA256, EXTRACT (the path in an archive to take,
# empty when the file is the tool), BIN (a folder inside EXTRACT to put on the PATH instead), ON_PATH ("false" leaves the PATH alone), and CACHE_ROOT (where the downloads are kept; ~/.cache/cached-tool
# by default). The SHA-256 is checked on every run, from the cache as from the network: what runs is
# the pinned file or nothing.
set -euo pipefail

fail() {
  echo "::error title=cached-tool::$*" >&2
  exit 1
}

out() {
  echo "$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >>"$GITHUB_OUTPUT"; fi
}

[[ "${NAME:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "name '${NAME:-}' is not a plain file name"
[[ "${VERSION:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]] || fail "version '${VERSION:-}' is not a plain version"
[[ "${SHA256:-}" =~ ^[0-9a-fA-F]{64}$ ]] || fail "sha256 for $NAME is not 64 hex digits"
# https, or this machine's loopback (scripts/ci-tool-cache.test.ts serves the tool from there).
[[ "${URL:-}" =~ ^(https://|http://127\.0\.0\.1:[0-9]+/)[^[:space:]]+$ ]] || fail "url for $NAME is not an https address"
[[ "${EXTRACT:-}" != /* && "${EXTRACT:-}" != *..* ]] || fail "extract '$EXTRACT' must be a path inside the archive"
[[ "${BIN:-}" != /* && "${BIN:-}" != *..* ]] || fail "bin '$BIN' must be a folder inside extract"
[[ -z "${BIN:-}" || -n "${EXTRACT:-}" ]] || fail "bin '$BIN' needs extract: the toolchain's folder in the archive"

sha256="$(printf '%s' "$SHA256" | tr '[:upper:]' '[:lower:]')"
cache_root="${CACHE_ROOT:-$HOME/.cache/cached-tool}"
cache_dir="$cache_root/$NAME-$VERSION-${sha256:0:12}"
file="$cache_dir/${URL##*/}"

sum() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

case "${1:-}" in
  where)
    # actions/cache takes a native path: on Windows, C:\... rather than Git Bash's /c/...
    if command -v cygpath >/dev/null; then out "cache_dir=$(cygpath -w "$cache_dir")"; else out "cache_dir=$cache_dir"; fi
    ;;
  install)
    downloaded=false
    if [ -f "$file" ] && [ "$(sum "$file")" = "$sha256" ]; then
      echo "$NAME $VERSION: from the cache, SHA-256 checked."
    else
      if [ -f "$file" ]; then
        echo "::warning title=cached-tool::$NAME $VERSION from the cache does not match its SHA-256; downloading it again."
      fi
      rm -rf "$cache_dir"
      mkdir -p "$cache_dir"
      echo "$NAME $VERSION: not in the cache, downloading $URL"
      # A stall of 30 s with no byte arriving gives the try up and starts the next (--speed-limit,
      # --speed-time), rather than one capped try that eats the whole window: on 16 Dec 2026 a k3d
      # download sat 120 s at 0 bytes, hit --max-time, and no retry was left inside --retry-max-time.
      # (STALL_SECONDS is shorter only in scripts/ci-tool-cache.test.ts, which stalls a download.)
      curl -fsSL --connect-timeout 20 --speed-limit 1 --speed-time "${STALL_SECONDS:-30}" \
        --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 300 \
        -o "$file.part" "$URL"
      got="$(sum "$file.part")"
      if [ "$got" != "$sha256" ]; then
        rm -f "$file.part"
        fail "$NAME $VERSION from $URL has SHA-256 $got, not the pinned $sha256"
      fi
      mv "$file.part" "$file"
      downloaded=true
    fi
    dest="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/cached-tool/$NAME-$VERSION"
    rm -rf "$dest"
    mkdir -p "$dest"
    if [ -z "${EXTRACT:-}" ]; then
      tool="$dest/$NAME"
      case "$URL" in *.exe) tool="$tool.exe" ;; esac
      cp "$file" "$tool"
      chmod +x "$tool"
    else
      case "$file" in
        *.tar.gz | *.tgz) tar -xzf "$file" -C "$dest" "$EXTRACT" ;;
        *.tar.xz) tar -xJf "$file" -C "$dest" "$EXTRACT" ;;
        # On Windows with 7-Zip, which the Windows runner images list (actions/runner-images,
        # images/windows/Windows2025-Readme.md, "7zip"), and given Windows paths: the images never
        # listed unzip, and bash found none on win25-vs2026/20261207.335
        # (desktop/scripts/prefetch-tauri-tools.sh unpacks the same way).
        *.zip)
          case "$(uname -s)" in
            MINGW* | MSYS* | CYGWIN*) 7z x -y -bso0 -bsp0 "-o$(cygpath -w "$dest")" "$(cygpath -w "$file")" ;;
            *) unzip -q -o "$file" "$EXTRACT" "$EXTRACT/*" -d "$dest" || [ -e "$dest/$EXTRACT" ] ;;
          esac
          ;;
        *) fail "$URL is no archive this action opens (.tar.gz, .tgz, .tar.xz, .zip), so extract must be empty" ;;
      esac
      tool="$dest/$EXTRACT"
      [ -e "$tool" ] || fail "$EXTRACT is not in $URL"
    fi
    # A folder (a toolchain such as Zig) goes on the PATH itself; a file, the folder it is in; a
    # toolchain whose tools sit in a folder of their own (Go's go/bin), that folder (BIN).
    if [ -n "${BIN:-}" ]; then
      bin="$tool/$BIN"
      [ -d "$bin" ] || fail "$BIN is not a folder in $EXTRACT of $URL"
    elif [ -d "$tool" ]; then bin="$tool"; else bin="$(dirname "$tool")"; fi
    # Not on the PATH when ON_PATH is false: a second version beside the one the PATH already has.
    if [ -n "${GITHUB_PATH:-}" ] && [ "${ON_PATH:-true}" = true ]; then echo "$bin" >>"$GITHUB_PATH"; fi
    out "path=$tool"
    out "dir=$bin"
    out "downloaded=$downloaded"
    ;;
  *)
    fail "usage: tool.sh where|install"
    ;;
esac
