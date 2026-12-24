#!/usr/bin/env bash
# Writes main's line into backend-images.env: reads the file on stdin, prints it with its one
# OPENBOT_BACKEND_TAG line set to `main`, everything else as it was.
#
# Used by publish-release.yml's `main-images` job after a stable release. The release PR pinned the
# line to the release's own version (`v1.2.6`); main runs the images built from main, so the line
# goes back to `main`. It is never copied from an earlier commit: that copy is only right when the
# previous release's own post-release PR was merged, and when one wasn't (1.2.4's), the next two
# releases put main back on v1.2.4.
#
# Refuses (exit 1, nothing printed) a file without exactly one OPENBOT_BACKEND_TAG line, so a file
# somebody reshaped is never written half right.
set -euo pipefail
text="$(cat; printf x)"
text="${text%x}"
count="$(printf '%s' "$text" | grep -c '^OPENBOT_BACKEND_TAG=' || true)"
if [ "$count" != 1 ]; then
  echo "backend-images.env must set OPENBOT_BACKEND_TAG on exactly one line, not $count." >&2
  exit 1
fi
printf '%s' "$text" | sed 's/^OPENBOT_BACKEND_TAG=.*$/OPENBOT_BACKEND_TAG=main/'
