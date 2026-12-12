#!/usr/bin/env bash
# zizmor as scripts/zizmor-online.test.ts needs it: it records how it was asked
# ($FAKE_ZIZMOR_DIR/asked) and, when its online audits run, the REST requests the real one makes
# ($FAKE_ZIZMOR_DIR/requests).
#
# zizmor 1.32.0, measured with RUST_LOG=debug over this repository's workflows on 12 Dec 2026, asked
# api.github.com only GET /advisories?ecosystem=actions&affects=<owner/repo>@<version>, once for each
# distinct action (owner/repo) and version in the files it audited online: 21 over every workflow
# here. The version is a SHA pin's version comment, or a tag or branch ref itself; a SHA that names no
# version is looked up over git and, with no tag, not asked about. Its tags and branches went over git
# to github.com, outside the REST hour. So one request for each distinct action@version, and none
# offline.
#
# FAKE_ZIZMOR_REFUSE=1: online, GitHub refuses (zizmor 1.32.0's words for a 403, exit 1).
# FAKE_ZIZMOR_FINDING=<code>: online, a finding (zizmor's exit code for it, 11 to 14).
set -uo pipefail
dir="${FAKE_ZIZMOR_DIR:?}"
echo "$*" >> "$dir/asked"
online=1
skip=0
files=()
for arg in "$@"; do
  if [ "$skip" = 1 ]; then
    skip=0
    continue
  fi
  case "$arg" in
    --min-severity | --config) skip=1 ;;
    --no-online-audits | --offline) online=0 ;;
    --*) ;;
    .)
      while IFS= read -r found; do files+=("$found"); done < <(find .github/workflows .github/actions -type f \( -name '*.yml' -o -name '*.yaml' \) 2>/dev/null)
      ;;
    *) files+=("$arg") ;;
  esac
done
[ "$online" = 1 ] || exit 0
if [ -n "${FAKE_ZIZMOR_REFUSE:-}" ]; then
  cat >&2 <<'SAID'
fatal: no audit was performed
'known-vulnerable-actions' audit failed on file://./.github/actions/bun-cache/action.yml

Caused by:
    0: error in 'known-vulnerable-actions' audit
    1: request error while accessing GitHub API
    2: HTTP status client error (403 Forbidden) for url (https://api.github.com/advisories?ecosystem=actions&affects=actions%2Fcache%40v6.1.0)
SAID
  exit 1
fi
cat "${files[@]}" |
  sed -nE 's/^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]*([^.$[:space:]][^[:space:]]*)([[:space:]]+#[[:space:]]*([^[:space:]]+))?.*$/\2 \4/p' |
  awk '{
    at = index($1, "@"); ref = substr($1, at + 1)
    split(substr($1, 1, at - 1), path, "/"); action = path[1] "/" path[2]
    if ($2 ~ /^v?[0-9]/) version = $2
    else if (ref !~ /^[0-9a-f]{40}$/) version = ref
    else next
    print action "@" version
  }' |
  sort -u | wc -l | tr -d ' ' >> "$dir/requests"
finding="${FAKE_ZIZMOR_FINDING:-0}"
[ "$finding" = 0 ] || echo "error[known-vulnerable-actions]: action has a known vulnerability"
exit "$finding"
