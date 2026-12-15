#!/usr/bin/env bash
# Signs the 1Password helper a Mac build carries (`tauri.onepassword-helper.conf.json`), before
# `tauri build` pins its digest (build.rs). Signing rewrites the file, so it comes first.
#
# Tauri signs the app's own binary, not its resources, and notarization refuses any Mach-O in the
# app that is not signed with a Developer ID Application certificate, with the hardened runtime and
# a secure timestamp. The helper is signed with those, and always with its one entitlement,
# `disable-library-validation` (onepassword-helper.entitlements.plist): without it the hardened
# runtime refuses 1Password's own library, which another team signs. The helper checks that
# library's Team ID itself before loading it.
#
# Usage: sign-onepassword-helper.sh <helper> <identity> <entitlements>
# An identity of `-` signs ad hoc, with no timestamp, for a local build. A blank identity, only
# whitespace, is refused: codesign would look it up in the keychain and sign with whatever matches.
set -euo pipefail

helper="${1:?the helper}"
identity="${2:?the signing identity, or - for ad hoc}"
entitlements="${3:?the entitlements for the helper}"

if [ -z "${identity//[[:space:]]/}" ]; then
  echo "::error::The signing identity is blank. Pass a Developer ID, or - to sign ad hoc." >&2
  exit 1
fi
test -f "$helper" || { echo "No helper at $helper" >&2; exit 1; }
test -f "$entitlements" || { echo "No entitlements at $entitlements" >&2; exit 1; }
timestamp=--timestamp
if [ "$identity" = "-" ]; then
  timestamp=--timestamp=none
fi

codesign --force --sign "$identity" --options runtime "$timestamp" \
  --entitlements "$entitlements" "$helper"
codesign --verify --strict "$helper"
echo "Signed the 1Password helper at $helper."
