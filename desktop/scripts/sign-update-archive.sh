#!/usr/bin/env bash
# Signs a Desktop updater archive, native or regular (the Mac .app.tar.gz, the Windows -setup.exe), with its
# version under the signature, and writes <archive>.sig as the updater reads it.
#
#   desktop/scripts/sign-update-archive.sh ARCHIVE VERSION OVERLAY
#
# latest.json is not signed: with no version under the signature, whoever serves the feed could
# announce any version over an older signed archive. The native Desktop is built with
# `requireSignedVersion` (signed-build.ts, withNativeUpdater), so it refuses a signature that names
# no version or another one, also when the update is the regular app (desktop/release-app.json). A
# regular app takes a signature with or without one, and refuses another version's. `tauri
# signer sign` writes no version, so this signs with minisign itself, with the same updater key
# (TAURI_SIGNING_PRIVATE_KEY, the key or a file holding it, and TAURI_SIGNING_PRIVATE_KEY_PASSWORD),
# in the trusted comment the Tauri CLI writes: timestamp, file and version, tab separated.
#
# The signature is checked before it is kept: it must verify against plugins.updater.pubkey in
# OVERLAY, and carry exactly this version.
set -euo pipefail

archive="${1:?archive}"
version="${2:?version}"
overlay="${3:?overlay}"
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "::error::The version to sign must be X.Y.Z or X.Y.Z-PRERELEASE, not '$version'."
  exit 1
fi
[ -f "$archive" ] || { echo "::error::No updater archive at $archive."; exit 1; }
key="${TAURI_SIGNING_PRIVATE_KEY:-}"
[ -n "$key" ] || { echo "::error::TAURI_SIGNING_PRIVATE_KEY is not set: nothing to sign the update with."; exit 1; }

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/update-signature.XXXXXX")"
trap 'rm -rf "$work"' EXIT
# The Tauri key is base64 of minisign's secret key file, given as is or as a path to it.
if [ -f "$key" ]; then
  tr -d '\r\n' < "$key" | base64 -d > "$work/updater.key"
else
  printf '%s' "$key" | tr -d '\r\n' | base64 -d > "$work/updater.key"
fi
jq -r '.plugins.updater.pubkey' "$overlay" | base64 -d > "$work/updater.pub"

comment="timestamp:$(date +%s)	file:$(basename "$archive")	version:$version"
# minisign reads the key's password from standard input when it is not a terminal.
printf '%s\n' "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" |
  minisign -S -s "$work/updater.key" -m "$archive" -x "$work/archive.minisig" \
    -c "signature from tauri secret key" -t "$comment" > /dev/null
if ! minisign -V -q -p "$work/updater.pub" -m "$archive" -x "$work/archive.minisig"; then
  echo "::error::The updater signature of $(basename "$archive") does not verify against plugins.updater.pubkey in $(basename "$overlay"). Every installed app would refuse this update."
  exit 1
fi
trusted="$(sed -n 's/^trusted comment: //p' "$work/archive.minisig")"
fields="$(printf '%s\n' "$trusted" | tr '\t' '\n')"
if [ "$(printf '%s\n' "$fields" | grep -c '^version:')" != 1 ] || ! printf '%s\n' "$fields" | grep -xF "version:$version" >/dev/null; then
  echo "::error::The updater signature of $(basename "$archive") does not carry version $version."
  exit 1
fi
base64 < "$work/archive.minisig" | tr -d '\n' > "$archive.sig"
echo "Signed $(basename "$archive") for the updater as version $version; the signature verifies against the app's public key."
