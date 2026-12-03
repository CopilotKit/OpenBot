"""
Summarise a recorded AG-UI run input: what the client offered the agent.

    uv run inspect_run.py runs/<timestamp>-<runId>.json     # one run
    uv run inspect_run.py                                   # the newest run in runs/

Prints the tool names, render_ui's target enum, the generative UI guide's Targets and Components
(names only), every context entry's description and size, and each system message's first 400 chars.
"""

import json
import re
import sys
from pathlib import Path

RUNS_DIR = Path(__file__).parent / "runs"
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*$")
# A bullet or heading line that starts with a name, optionally in backticks, bold or quotes:
# "- Card: ...", "### `Chart`", and as CopilotKit's guide writes them, '- **Box**: ...' and '- "chat" (...)'.
ITEM = re.compile(r"^\s*(?:[-*+]\s+|#{2,6}\s+)(?:\*\*|`|\")?([A-Za-z][\w.-]*)")


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(part.get("text", "") for part in content if isinstance(part, dict))
    return ""


def sections(markdown: str) -> dict[str, list[str]]:
    """Map each heading (lowercased) to the lines under it, up to the next heading of the same or higher level."""
    lines = markdown.splitlines()
    found: dict[str, list[str]] = {}
    for index, line in enumerate(lines):
        match = HEADING.match(line)
        if not match:
            continue
        level = len(match.group(1))
        body: list[str] = []
        for following in lines[index + 1 :]:
            nested = HEADING.match(following)
            if nested and len(nested.group(1)) <= level:
                break
            body.append(following)
        found.setdefault(match.group(2).strip().lower(), body)
    return found


def names_in(body: list[str], level_only: bool) -> list[str]:
    """Names that open a bullet or sub-heading line in a section, in order, without repeats."""
    names: list[str] = []
    for line in body:
        if level_only and line.startswith(("  ", "\t")):
            continue  # nested bullets describe props, not components
        match = ITEM.match(line)
        if match and match.group(1) not in names:
            names.append(match.group(1))
    return names


def section_named(found: dict[str, list[str]], word: str) -> tuple[str, list[str]] | None:
    for heading, body in found.items():
        if re.search(rf"\b{word}\b", heading):
            return heading, body
    return None


def main() -> None:
    if len(sys.argv) > 1:
        path = Path(sys.argv[1])
    else:
        recorded = sorted(p for p in RUNS_DIR.glob("*.json") if not p.name.startswith("live-check"))
        if not recorded:
            sys.exit(f"no recorded runs in {RUNS_DIR}")
        path = recorded[-1]
    run = json.loads(path.read_text())
    print(f"run: {path}")
    print(f"threadId {run.get('threadId')}  runId {run.get('runId')}")

    tools = run.get("tools") or []
    print(f"\ntools ({len(tools)}): {', '.join(t.get('name', '?') for t in tools)}")

    render_ui = next((t for t in tools if t.get("name") == "render_ui"), None)
    if render_ui:
        target = (render_ui.get("parameters") or {}).get("properties", {}).get("target", {})
        print(f"render_ui target enum: {target.get('enum')}")
        print(f"render_ui description: {render_ui.get('description')}")
    else:
        print("render_ui: not offered")

    context = run.get("context") or []
    print(f"\ncontext ({len(context)}):")
    for entry in context:
        print(f"  - {entry.get('description')!r}: {len(entry.get('value') or '')} chars")

    guide = next((e for e in context if "generative ui" in (e.get("description") or "").lower()), None)
    if guide:
        found = sections(guide.get("value") or "")
        for word, level_only in (("targets", False), ("components", True)):
            section = section_named(found, word)
            if section:
                heading, body = section
                print(f"\nguide '{heading}': {', '.join(names_in(body, level_only)) or '(no names found)'}")
            else:
                print(f"\nguide: no '{word}' section; headings are: {', '.join(found) or '(none)'}")
    else:
        print("\nno generative UI guide in context")

    messages = run.get("messages") or []
    roles = [m.get("role") for m in messages]
    print(f"\nmessages ({len(messages)}): {', '.join(roles)}")
    for message in messages:
        if message.get("role") in ("system", "developer"):
            text = text_of(message.get("content"))
            print(f"\n{message.get('role')} message ({len(text)} chars), first 400:\n{text[:400]}")


if __name__ == "__main__":
    main()
