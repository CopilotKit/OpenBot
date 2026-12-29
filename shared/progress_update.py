"""Whether a progress update is shown: the rule in progress-update-rule.json, for the Python engines.

The same rule shared/progress-update.ts reads for the server and the LangGraph engine, tested against
the same real lines (fixtures/progress-updates-real.json). A progress update's text is a summary written
by a model other than the Bot's, and now and then that model writes about what it was handed, or
declines, instead of summarizing: such a line is dropped, never shown.
"""

import json
import re
from pathlib import Path

_RULE = json.loads((Path(__file__).resolve().parent / "progress-update-rule.json").read_text("utf-8"))
_DROPPED = [re.compile(entry["pattern"], re.IGNORECASE) for entry in _RULE["drop"]]


def is_progress_line(text):
    """Whether a progress update's text is a line for the person: not empty, and not about its own input."""
    if not isinstance(text, str):
        return False
    line = text.strip()
    return line != "" and not any(pattern.search(line) for pattern in _DROPPED)
