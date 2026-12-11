#!/usr/bin/env bash
# Writes the pytest JUnit reports in this folder from real runs of the fixture beside it, for
# scripts/flaky-tests-runners.test.ts on a machine without pytest-rerunfailures. Needs a Python with
# pytest and pytest-rerunfailures (PYTHON).
#
#   PYTHON=/path/to/venv/bin/python bash scripts/flaky-tests.fixtures/junit/capture.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fixtures="$(dirname "$here")"
python="${PYTHON:-python3}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for case in flaky flaky,broken; do
  name="pytest-${case/,/-}"
  rm -rf "$work/mark"
  mkdir -p "$work/mark"
  select="not always_fails"
  if [ "$case" = flaky,broken ]; then select="fails"; fi
  (cd "$(dirname "$fixtures")/.." && FLAKY_FIXTURE_DIR="$work/mark" "$python" -m pytest \
    scripts/flaky-tests.fixtures/pytest -q -p no:cacheprovider -k "$select" --reruns 1 \
    -o junit_family=xunit1 --junitxml "$here/$name.xml" >/dev/null 2>&1) || true
  # Without the capturing machine's name.
  perl -pi -e 's/ hostname="[^"]*"//' "$here/$name.xml"
done
ls "$here"
