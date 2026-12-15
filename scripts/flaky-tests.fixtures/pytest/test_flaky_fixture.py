"""Run by scripts/flaky-tests.test.ts through pytest, never by a harness's suite.

FLAKY_FIXTURE_DIR names a folder that is empty when the run starts: the flaky test fails on its
first go, leaves a mark there, and passes on its rerun (pytest-rerunfailures, --reruns 1).
"""

import os
from pathlib import Path


def test_fails_once_then_passes():
    mark = Path(os.environ["FLAKY_FIXTURE_DIR"]) / "pytest-flaky"
    if not mark.exists():
        mark.write_text("failed once")
        assert False, "the first go fails"


def test_always_fails():
    assert 1 == 2, "the thing it checks"


def test_passes():
    assert True
