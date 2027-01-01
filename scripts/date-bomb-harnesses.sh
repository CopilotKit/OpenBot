#!/usr/bin/env bash
# The Python harnesses' tests, one harness after another, for the Date bomb's moved clock
# (.github/workflows/date-bomb.yml, `others`, which makes each one's venv first). Each runs as ci.yml's
# `python-harness` runs it, to its end, and each that fails is named in an error of its own.
#
#   bash scripts/date-bomb-harnesses.sh <harness...>
set -uo pipefail
venvs="${RUNNER_TEMP:?}/python-harnesses"
failed=()
for harness in "$@"; do
  echo "----- $harness"
  (
    . "$venvs/$harness/bin/activate" || exit 1
    bun scripts/flaky-tests.ts run --junit "$venvs/$harness.xml" -- \
      python -m pytest "$harness/tests" -q --reruns 1 -o junit_family=xunit1 -o cache_dir="$venvs/$harness.pytest-cache" --junitxml "$venvs/$harness.xml"
  ) || {
    failed+=("$harness")
    echo "::error title=python harness ($harness)::$harness's tests failed with the clock moved (its output is above)."
  }
done
echo "Tested $# harnesses, ${#failed[@]} failed${failed[*]:+: ${failed[*]}}."
[ "$#" -gt 0 ] && [ "${#failed[@]}" -eq 0 ]
