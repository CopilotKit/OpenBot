#!/usr/bin/env bash
# Installs minisign for every job that signs the updater archive with the updater key: the upstream release, pinned by version and SHA-256, never whatever a package
# manager serves that day. The binary is put in DIR (default $RUNNER_TEMP/minisign) and DIR is added
# to $GITHUB_PATH when it is set.
#
# Usage: scripts/install-minisign.sh [DIR]
#
# jedisct1/minisign 0.12 (signed 16 Jan 2025). The SHA-256s are of the release's own files; a
# download that differs stops here, before minisign ever sees a key.
#
# Checked 24 Dec 2026: both files verify against the release's own .minisig (Ed25519 over BLAKE2b-512,
# and the trusted comment naming each file) under the key in minisign's README at tag 0.12,
#   RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3 (key id 1fe8b442180f62e7),
# checked with OpenSSL rather than with the downloaded minisign itself, and the files so verified
# have exactly the SHA-256s below.
set -euo pipefail
version=0.12
base="https://github.com/jedisct1/minisign/releases/download/$version"
dir="${1:-${RUNNER_TEMP:?Set RUNNER_TEMP or name a directory}/minisign}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset="minisign-$version-linux.tar.gz" sha=9a599b48ba6eb7b1e80f12f36b94ceca7c00b7a5173c95c3efc88d9822957e73 member=minisign-linux/x86_64/minisign ;;
  Linux-aarch64) asset="minisign-$version-linux.tar.gz" sha=9a599b48ba6eb7b1e80f12f36b94ceca7c00b7a5173c95c3efc88d9822957e73 member=minisign-linux/aarch64/minisign ;;
  Darwin-arm64) asset="minisign-$version-macos.zip" sha=89000b19535765f9cffc65a65d64a820f433ef6db8020667f7570e06bf6aac63 member=minisign ;;
  *) echo "::error::No pinned minisign for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# not cached: a signing job, with no caches (scripts/ci-tool-cache.test.ts)
curl --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 300 --connect-timeout 20 \
  --fail --silent --show-error --location --proto '=https' --output "$work/$asset" "$base/$asset"
got="$(shasum -a 256 "$work/$asset" | cut -d' ' -f1)"
if [ "$got" != "$sha" ]; then
  echo "::error::$asset is $got, not the pinned $sha" >&2
  exit 1
fi
mkdir -p "$work/unpacked" "$dir"
# bsdtar on macOS reads the zip too; GNU tar on Linux reads the tarball.
tar -xf "$work/$asset" -C "$work/unpacked" "$member"
install -m 0755 "$work/unpacked/$member" "$dir/minisign"
"$dir/minisign" -v
if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$dir" >> "$GITHUB_PATH"
fi
