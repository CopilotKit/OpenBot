"""The one context room, read from Python the way the TypeScript reads it.

`shared/context-room.ts` is the rule every TypeScript engine and the server keep; `shared/context_room.py`
is the same rule for the Python Bots. Both are held to the cases in
`shared/fixtures/context-room-cases.json`, built from the TypeScript (`shared/tests/context-room-cases.ts`)
and checked against it by `shared/tests/context-room-cases.test.ts`: the plan for each case's
entries, held room and rule (what is cleared, in what words, what is left out, how many tokens it
comes to), the previews of results in other scripts than Latin, and the triggers. So a Python Bot
and the server never clear one thread differently.
"""

import hashlib
import json
import math
import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"

sys.path.insert(0, str(SHARED))
from context_room import (  # noqa: E402
    RoomRule,
    anthropic_clearing,
    cut_note,
    cut_result,
    forwarded_room,
    harder_rule,
    held_after,
    left_out_note,
    plan_room,
    preview_note,
    room_rule,
    room_rule_for,
)
from context_window import clear_trigger_for, price_cliff_tokens  # noqa: E402
from model_call_policy import provider_behind, route_policy  # noqa: E402

FIXTURE = json.loads(
    (SHARED / "fixtures" / "context-room-cases.json").read_text(encoding="utf-8")
)


def expand(text):
    if isinstance(text, str):
        return text
    return "".join(words * times for words, times in text["parts"])


def entries_of(entries):
    return [
        {**entry, "text": expand(entry["text"])} if entry["kind"] == "result" else entry
        for entry in entries
    ]


def rule_of(spec):
    if spec.get("route"):
        rule = room_rule_for(
            route_policy(spec["route"]), spec.get("model"), spec.get("window")
        )
    elif spec.get("stage"):
        rule = harder_rule(spec["trigger"], spec["stage"])
    else:
        rule = room_rule(spec["trigger"], None, spec.get("native"))
    if spec.get("recall") is False:
        rule = RoomRule(**{**rule.__dict__, "recall": False})
    if "clearAtLeast" in spec:
        rule = RoomRule(**{**rule.__dict__, "clear_at_least": spec["clearAtLeast"]})
    return rule


def as_typescript(rule):
    """A rule in the TypeScript's own words, to compare with the file."""
    return {
        "trigger": rule.trigger,
        "low": rule.low,
        "keep": rule.keep,
        "keepTokens": rule.keep_tokens,
        "clearAtLeast": rule.clear_at_least,
        "previewChars": rule.preview_chars,
        "charsPerToken": rule.chars_per_token,
        "holdBoundary": rule.hold_boundary,
        "clearResults": rule.clear_results,
        "recall": rule.recall,
        "oldSteps": rule.old_steps,
        "lowShare": rule.low_share,
        "ceiling": rule.ceiling,
        "nativeLeast": rule.native_least,
        # Written only where it is False, as the TypeScript's harder rule writes it.
        **({} if rule.keeps_turn_answers else {"keepsTurnAnswers": False}),
        # Written only on a "cut_once" route, as `roomRuleFor` writes them.
        **(
            {
                "kind": rule.kind,
                "cut": rule.cut,
                "compactAt": rule.compact_at,
                "window": rule.window,
            }
            if rule.kind == "cut_once"
            else {}
        ),
        # Written only on a "compact" route (Claude Code's), as `roomRuleFor` writes them.
        **(
            {
                "kind": rule.kind,
                "compactAt": rule.compact_at,
                "window": rule.window,
                "keepRecent": rule.keep_recent,
                "hardCap": rule.hard_cap,
            }
            if rule.kind == "compact"
            else {}
        ),
        # Written on a rule picked by route, as `roomRuleFor` names it.
        **({"name": rule.name} if rule.name else {}),
        **({"route": rule.route} if rule.route else {}),
    }


# Notes longer than this are written as their length and hash (`LONG_NOTE_UNITS`, `noteView`).
LONG_NOTE_UNITS = 8_000


def note_view(note):
    units = len(note.encode("utf-16-le", "surrogatepass")) // 2
    if units <= LONG_NOTE_UNITS:
        return note
    return {"units": units, "sha256": hashlib.sha256(note.encode("utf-8")).hexdigest()}


@pytest.mark.parametrize(
    "case", FIXTURE["cases"], ids=[case["name"] for case in FIXTURE["cases"]]
)
def test_the_plan_is_the_typescript_plan(case):
    held = case.get("held")
    plan = plan_room(
        entries_of(case["entries"]),
        held,
        rule_of(case["rule"]),
        case.get("extraChars", 0),
    )
    expected = case["expected"]
    assert {call: note_view(note) for call, note in plan.notes.items()} == expected["notes"]
    assert plan.added == expected["added"]
    assert sorted(plan.left_out) == expected["leftOut"]
    assert plan.left_out_added == expected["leftOutAdded"]
    assert plan.left_out_steps == expected["leftOutSteps"]
    assert math.isclose(plan.tokens, expected["tokens"], abs_tol=0.0011)
    assert plan.counted == expected["counted"]
    assert plan.chars == expected["chars"]
    assert plan.floor_forced == expected["floorForced"]
    assert held_after(held, plan) == expected["heldAfter"]


@pytest.mark.parametrize(
    "case",
    FIXTURE["previews"],
    ids=[f"{case['entry']['callId']}-{case['recall']}" for case in FIXTURE["previews"]],
)
def test_a_preview_is_the_typescript_preview_word_for_word(case):
    assert (
        preview_note(case["entry"], case["previewChars"], case["recall"])
        == case["note"]
    )


def test_notes_forwarded_rooms_triggers_and_rules_are_the_typescript_ones():
    for case in FIXTURE["leftOutNotes"]:
        assert left_out_note(case["steps"], case["recall"]) == case["note"]
    for case in FIXTURE["forwarded"]:
        assert forwarded_room(case["held"], case["native"]) == case["forwarded"]
    for case in FIXTURE["triggers"]:
        # A case with a route asks its price cliff of the provider behind it, as every engine does.
        question = case.get("question")
        cliff = (
            price_cliff_tokens(
                **provider_behind(
                    sign_in=question.get("signIn"),
                    base_url=question.get("baseUrl"),
                    provider=question.get("provider"),
                    model=question.get("model"),
                )
            )
            if question
            else None
        )
        if question:
            assert cliff == case["cliff"], question
        assert clear_trigger_for(case["window"], cliff) == case["trigger"]
    for case in FIXTURE["rules"]:
        assert as_typescript(rule_of(case["spec"])) == case["rule"]
    # Codex's cut, byte for byte, as the TypeScript cuts (`cutResult`), and cut again to itself.
    codex = route_policy("openai-api")
    cut = room_rule_for(codex, "gpt-6.1-sol").cut
    for case in FIXTURE["cuts"]:
        note = case.get("note")
        if note:
            assert note == cut_note("res_0123456789abcdef01234567", "fireflies_get_transcript")
        once = cut_result(expand(case["text"]), cut, note)
        assert note_view(once) == case["cut"]
        assert (cut_result(once, cut, note) == once) == case["again"]
    # Anthropic's own clearing, one clearing down to the low mark, as the TypeScript sends it.
    for case in FIXTURE["nativeClearings"]:
        clearing = anthropic_clearing(
            route_policy(case["route"]), case["trigger"], case["latest"]
        )
        expected = case["clearing"]
        if expected is None:
            assert clearing is None, case["route"]
            continue
        assert clearing == {
            "beta": expected["beta"],
            "context_management": expected["contextManagement"],
        }, case
