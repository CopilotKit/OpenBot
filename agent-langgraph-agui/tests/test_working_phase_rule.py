"""The Python port of the working-line rule says what the TypeScript rule says, on the same real inputs.

The rule lives in shared/progress-update.ts (`isWorkingPhase`, `isProgressLine`), which the server and
the LangGraph (TypeScript) engine read, and is ported in shared/progress_update.py
(`is_working_phase`, `is_progress_line`), which this engine reads. Each input is run through both, the
TypeScript side by bun, and every answer must match: a phase OpenAI's Responses API gives a message
("commentary", "final_answer", or none at all from a model that marks nothing), spellings it never
gives, and the real lines models wrote (shared/fixtures/progress-updates-real.json, with the GPT
commentary line seen in real use).
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"
sys.path.insert(0, str(SHARED))
from progress_update import is_progress_line, is_working_phase  # noqa: E402

PHASES = ["commentary", "final_answer", None, "", "Commentary", "analysis", 0, True]
LINES = [
    line["text"]
    for line in json.loads((SHARED / "fixtures" / "progress-updates-real.json").read_text("utf-8"))[
        "lines"
    ]
] + [
    # The line a GPT Bot's reply opened with, marked commentary, in real use on GPT-6.3 Astra.
    "The pricing thread changed course: the team skipped the proposed A/B test. I'll separate "
    "decisions like that from updates that don't identify who approved them.",
    "",
    "   \n",
]

# The TypeScript rule, asked about every input at once.
_ASK_TS = """
const { isProgressLine, isWorkingPhase } = await import(process.argv[2]);
const { phases, lines } = JSON.parse(await Bun.stdin.text());
console.log(JSON.stringify({
  phases: phases.map((phase) => isWorkingPhase(phase)),
  lines: lines.map((line) => isProgressLine(line)),
}));
"""


@pytest.fixture(scope="module")
def typescript(tmp_path_factory):
    bun = shutil.which("bun")
    assert bun, "bun runs the TypeScript rule; it is installed wherever these tests run"
    script = tmp_path_factory.mktemp("working-phase-rule") / "ask.ts"
    script.write_text(_ASK_TS, "utf-8")
    answered = subprocess.run(
        [bun, str(script), str(SHARED / "progress-update.ts")],
        input=json.dumps({"phases": PHASES, "lines": LINES}),
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    return json.loads(answered.stdout)


@pytest.mark.parametrize("index", range(len(PHASES)), ids=[repr(p) for p in PHASES])
def test_a_phase_is_a_working_line_in_python_exactly_where_it_is_in_typescript(typescript, index):
    assert is_working_phase(PHASES[index]) == typescript["phases"][index], PHASES[index]


@pytest.mark.parametrize("index", range(len(LINES)), ids=[line[:40] for line in LINES])
def test_a_line_is_shown_in_python_exactly_where_it_is_in_typescript(typescript, index):
    assert is_progress_line(LINES[index]) == typescript["lines"][index], LINES[index]


def test_only_the_commentary_mark_is_a_working_line():
    assert [p for p in PHASES if is_working_phase(p)] == ["commentary"]
