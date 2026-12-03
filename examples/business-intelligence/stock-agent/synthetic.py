"""
A synthetic AG-UI run input shaped like the one OpenBot sends a connected Bot for a business question.

Used by live_check.py (against a real model) and test_stock_agent.py (against a recording fake model).
It mirrors the shape, not the exact text: OpenBot's real guide is longer. Record a real run from
OpenBot (see README) and read it with inspect_run.py to see the real thing.
"""

import json
import uuid

ROLE = (
    "You answer business questions about sales data. Read data only with your tools. "
    "Draw answers with render_ui: a KPI card then a bar chart."
)
QUESTION = "What were bookings by region last quarter?"

GUIDE_DESCRIPTION = "Generative UI guide: available components, functions, targets, and how to call render_ui."

GUIDE = """\
# Generative UI

Draw answers as UI by calling `render_ui` with A2UI v1.0 operations. Every operation carries
"version": "1.0". Create a surface once with createSurface (catalogId "openbot/ui@1"), then send
updateComponents with a flat list of components. Each component has an "id" and a "component" name;
containers point at children by id. The component with id "root" is drawn first.

## Targets

- chat: the conversation column. Narrow: stack, don't put things side by side.

## Components

- Card: { child: id } A bordered panel.
- Column: { children: id[], gap?: "sm"|"md"|"lg" } Stacks children vertically.
- Row: { children: id[], gap?, align? } Lays children out horizontally.
- Text: { text: string, size?: "xs"|"sm"|"md"|"lg"|"xl"|"2xl", weight?: "regular"|"medium"|"bold", color?: "primary"|"secondary"|"positive"|"negative" }
- Badge: { text: string, tone?: "neutral"|"positive"|"negative"|"warning" }
- Chart: { chartType: "bar"|"line"|"area"|"pie", data: object[], xKey: string, series: string[], format?: "number"|"currency"|"percent", currency?: string }

## Example

{"target":"chat","operations":[
 {"version":"1.0","createSurface":{"surfaceId":"s1","catalogId":"openbot/ui@1"}},
 {"version":"1.0","updateComponents":{"surfaceId":"s1","components":[
  {"id":"root","component":"Card","child":"body"},
  {"id":"body","component":"Column","children":["a","b"]},
  {"id":"a","component":"Text","text":"Bookings","size":"sm","color":"secondary"},
  {"id":"b","component":"Chart","chartType":"bar","data":[{"region":"EMEA","bookings":1}],"xKey":"region","series":["bookings"],"format":"currency","currency":"USD"}]}}]}

## Existing surfaces

None.
"""

EXECUTE_QUERY = {
    "name": "execute_query",
    "description": "Run a read-only SQL query against the sales warehouse and return the rows as JSON.",
    "parameters": {
        "type": "object",
        "properties": {"sql": {"type": "string", "description": "A single SELECT statement."}},
        "required": ["sql"],
    },
}

RENDER_UI = {
    "name": "render_ui",
    "description": (
        "Render or update generative UI surfaces, or call app functions, with A2UI v1.0 operations. "
        "Follow the generative UI guide in context."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "target": {"type": "string", "enum": ["chat"]},
            "operations": {
                "type": "array",
                "items": {"type": "object", "additionalProperties": True},
                "description": "A2UI v1.0 operations, applied in order.",
            },
        },
        "required": ["target", "operations"],
    },
}

# What execute_query returns in the second run: bookings by region for the last quarter.
QUERY_ROWS = [
    {"region": "North America", "bookings": 4_820_000},
    {"region": "EMEA", "bookings": 3_150_000},
    {"region": "APAC", "bookings": 1_940_000},
    {"region": "LATAM", "bookings": 610_000},
]


def first_run(thread_id: str | None = None) -> dict:
    """The run that asks the question: a system message (the Bot's role), the user's question, tools, context."""
    return {
        "threadId": thread_id or f"thread-{uuid.uuid4()}",
        "runId": f"run-{uuid.uuid4()}",
        "state": {},
        "messages": [
            {"id": "m-role", "role": "system", "content": ROLE},
            {"id": "m-user", "role": "user", "content": QUESTION},
        ],
        "tools": [EXECUTE_QUERY, RENDER_UI],
        "context": [{"description": GUIDE_DESCRIPTION, "value": GUIDE}],
        "forwardedProps": {},
    }


def next_run(previous: dict, tool_calls: list[dict], results: dict[str, object]) -> dict:
    """The run after the agent's tool call(s): the same conversation plus the calls and their results.

    ``tool_calls`` are AG-UI ToolCall dicts ({id, type, function: {name, arguments}}); ``results`` maps a
    tool call id to what the tool returned.
    """
    messages = list(previous["messages"])
    messages.append({"id": f"m-{uuid.uuid4()}", "role": "assistant", "toolCalls": tool_calls})
    for call in tool_calls:
        messages.append(
            {
                "id": f"m-{uuid.uuid4()}",
                "role": "tool",
                "toolCallId": call["id"],
                "content": json.dumps(results[call["id"]]),
            }
        )
    return {**previous, "runId": f"run-{uuid.uuid4()}", "messages": messages}
