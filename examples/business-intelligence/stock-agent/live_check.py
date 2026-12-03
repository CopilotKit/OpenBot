"""
Live local check (opt-in, not CI): drive the running stock agent the way OpenBot would.

Run 1 posts the synthetic business question (system role, user question, execute_query and render_ui
tools, the generative UI guide in context) and shows the tool call(s) the model makes. Each next run
supplies the tool results, as OpenBot does after running a tool, until the model calls render_ui; its
A2UI operations are printed in full.

    uv run --env-file ../../../.env app.py --port 4610   # in one terminal
    uv run live_check.py                            # in another

Spends real model tokens. Writes the final render_ui arguments to runs/live-check-render_ui.json.
"""

import json
import os
import sys
from pathlib import Path

import httpx

import synthetic

URL = os.environ.get("AGENT_URL", f"http://127.0.0.1:{os.environ.get('PORT', '4610')}/ag-ui")
MAX_RUNS = 5


def post_run(run_input: dict) -> tuple[list[dict], list[str], list[dict]]:
    """POST one run; return (tool calls, assistant text chunks, all events)."""
    headers = {"content-type": "application/json", "accept": "text/event-stream"}
    if key := os.environ.get("REQUIRE_KEY"):
        headers["authorization"] = key
    events: list[dict] = []
    with httpx.stream("POST", URL, json=run_input, headers=headers, timeout=300) as response:
        if response.status_code != 200:
            response.read()
            sys.exit(f"agent answered {response.status_code}: {response.text}")
        for line in response.iter_lines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))

    calls: dict[str, dict] = {}
    text: list[str] = []
    for event in events:
        kind = event.get("type")
        if kind == "TOOL_CALL_START":
            calls[event["toolCallId"]] = {"id": event["toolCallId"], "name": event["toolCallName"], "args": ""}
        elif kind == "TOOL_CALL_ARGS":
            calls[event["toolCallId"]]["args"] += event["delta"]
        elif kind == "TEXT_MESSAGE_CONTENT":
            text.append(event["delta"])
        elif kind == "RUN_ERROR":
            sys.exit(f"run error: {event.get('message')}")
    return list(calls.values()), text, events


def main() -> None:
    run_input = synthetic.first_run()
    for number in range(1, MAX_RUNS + 1):
        calls, text, events = post_run(run_input)
        kinds = [e.get("type") for e in events]
        print(f"\n=== run {number}: {len(events)} events, first {kinds[0] if kinds else None}, last {kinds[-1] if kinds else None}")
        if text:
            print("assistant text:", "".join(text).strip()[:600])
        if not calls:
            print("no tool call; the run ended with text only.")
            return
        for call in calls:
            args = json.loads(call["args"] or "{}")
            if call["name"] == "render_ui":
                print(f"tool call: render_ui target={args.get('target')!r}")
                print(json.dumps(args.get("operations"), indent=2))
                out = Path(__file__).parent / "runs" / "live-check-render_ui.json"
                out.parent.mkdir(exist_ok=True)
                out.write_text(json.dumps(args, indent=2) + "\n")
                print(f"(saved to {out})")
            else:
                print(f"tool call: {call['name']} {json.dumps(args)}")
        if any(call["name"] == "render_ui" for call in calls):
            return

        tool_calls = [
            {"id": c["id"], "type": "function", "function": {"name": c["name"], "arguments": c["args"] or "{}"}}
            for c in calls
        ]
        results = {
            c["id"]: synthetic.QUERY_ROWS if c["name"] == "execute_query" else {"error": f"unknown tool {c['name']}"}
            for c in calls
        }
        run_input = synthetic.next_run(run_input, tool_calls, results)
    print(f"stopped after {MAX_RUNS} runs without a render_ui call.")


if __name__ == "__main__":
    main()
