#!/usr/bin/env bash
# Checks that a built OpenBot.app carries the 1Password helper, signed the way notarization requires
# and with exactly the entitlement it needs: a Developer ID Application certificate of the app's own
# team, the hardened runtime, a secure timestamp, and `disable-library-validation` alone. No
# `get-task-allow`, which notarization refuses, and no `allow-jit`, which Go does not need. See
# sign-onepassword-helper.sh. The helper's folder holds the helper and nothing else: the app copies
# the whole folder (tauri.onepassword-helper.conf.json).
#
# Usage: verify-onepassword-helper.sh <OpenBot.app> developer-id|adhoc
# `adhoc` checks a local build, which has no timestamp and no team to compare.
set -euo pipefail

app="${1:?the .app}"
mode="${2:?developer-id or adhoc}"
case "$mode" in
  developer-id | adhoc) ;;
  *)
    echo "::error::The mode must be developer-id or adhoc, not $mode." >&2
    exit 1
    ;;
esac
folder="$app/Contents/Resources/onepassword-helper"
helper="$folder/openbot-1password"
name="Contents/Resources/onepassword-helper/openbot-1password"
team=""
if [ "$mode" = developer-id ]; then
  if ! app_details="$(codesign -dv --verbose=4 "$app" 2>&1)"; then
    echo "::error::codesign could not read the signature of $app: $app_details" >&2
    exit 1
  fi
  team="$(sed -n 's/^TeamIdentifier=//p' <<<"$app_details")"
  if [ -z "$team" ] || [ "$team" = "not set" ]; then
    echo "::error::$app has no team to compare the helper's signature with." >&2
    exit 1
  fi
fi

if [ ! -x "$helper" ]; then
  echo "::error::$app has no 1Password helper: $name is missing or not executable." >&2
  exit 1
fi
extra=()
while IFS= read -r -d '' file; do
  extra+=("${file#"$folder"/}")
done < <(find "$folder" -mindepth 1 ! -path "$helper" -print0)
if [ "${#extra[@]}" -gt 0 ]; then
  echo "::error::Contents/Resources/onepassword-helper must hold only the helper, but it also holds: ${extra[*]}" >&2
  exit 1
fi

if ! codesign --verify --strict "$helper"; then
  echo "::error::$name is not validly signed." >&2
  exit 1
fi
if ! details="$(codesign -dv --verbose=4 "$helper" 2>&1)"; then
  echo "::error::codesign could not read the signature of $name: $details" >&2
  exit 1
fi
if ! grep -q 'flags=.*runtime' <<<"$details"; then
  echo "::error::$name does not have the hardened runtime." >&2
  exit 1
fi
if [ "$mode" = developer-id ]; then
  if ! grep -q '^Authority=Developer ID Application: ' <<<"$details" ||
    ! grep -qx "TeamIdentifier=$team" <<<"$details"; then
    echo "::error::$name is not signed with the app's own Developer ID ($team)." >&2
    exit 1
  fi
  grep -q '^Timestamp=' <<<"$details" || {
    echo "::error::$name has no secure timestamp." >&2
    exit 1
  }
fi

# The signed entitlements, as compact JSON, must be this one key and nothing else. codesign prints
# nothing for a signature with no entitlements; a failure to read them is its own error.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if ! codesign -d --entitlements - --xml "$helper" >"$work/entitlements.plist" 2>"$work/codesign.txt"; then
  echo "::error::codesign could not read the entitlements of $name: $(cat "$work/codesign.txt")" >&2
  exit 1
fi
signed=""
if [ -s "$work/entitlements.plist" ] &&
  ! signed="$(plutil -convert json -o - "$work/entitlements.plist" 2>&1)"; then
  echo "::error::plutil could not read the entitlements of $name: $signed" >&2
  exit 1
fi
expected='{"com.apple.security.cs.disable-library-validation":true}'
if [ "$signed" != "$expected" ]; then
  for unwanted in com.apple.security.get-task-allow com.apple.security.cs.allow-jit; do
    if grep -q "\"$unwanted\"" <<<"$signed"; then
      echo "::error::$name requests $unwanted, which it must not." >&2
    fi
  done
  echo "::error::$name must be signed with exactly com.apple.security.cs.disable-library-validation, but its entitlements are: ${signed:-none}." >&2
  exit 1
fi

echo "The app carries the 1Password helper, signed hardened with only disable-library-validation."
