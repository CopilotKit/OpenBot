import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { openWorkedFor } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * OpenBot's own tools read as words in the conversation, never as their identifiers.
 *
 * Seen on a live install: the step lines of one conversation read `copilotkit_load_skill`,
 * `list_bots` and `remember_personal_fact`, between lines that read "Searched the web" and "Asked
 * Knowledge". None of the three has a component of its own, so each is drawn as a plain line, and a
 * plain line named any tool missing from the label table by its identifier.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The line asks whether OpenBot is waiting on the person about this call; nothing is.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      {
        const approvals = approvalInboxResponse(url.pathname, {
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
        if (approvals) return approvals;
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  // A line a test opened is remembered for the page: the next test's starts folded.
  forgetOpenedLines();
  queryClient.clear();
});

/**
 * Until a line in the turn reads `words`, the turn's "Worked for" line opened as a person opens it:
 * a finished turn's steps are drawn once it is.
 */
async function lineSays(view: ReturnType<typeof render>, words: string) {
  return waitFor(() => {
    openWorkedFor(view.container);
    return view.getByText(words);
  });
}

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** One call of `name`, answered with `result` unless it is still running, then a sentence after it. */
function step(name: string, result?: string): Message[] {
  const id = `call-${name}`;
  return [
    {
      id: `a-${name}`,
      role: "assistant",
      content: "",
      toolCalls: [
        { id, type: "function", function: { name, arguments: "{}" } },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: `t-${name}`,
            role: "tool" as const,
            toolCallId: id,
            content: result,
          },
          {
            id: `s-${name}`,
            role: "assistant" as const,
            content: `After ${name}.`,
          },
        ]),
  ];
}

function draw(messages: Message[], busy = false) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("the tools a live conversation showed by identifier read as what they did", async () => {
  const view = draw([
    {
      id: "u1",
      role: "user",
      content: "Who else here could help with invoices?",
    },
    ...step("copilotkit_load_skill", '{"instructions":"..."}'),
    ...step("list_bots", "Finance Bot: yours"),
    ...step("remember_personal_fact", '{"id":"m1"}'),
  ]);
  expect(await lineSays(view, "Used a skill")).toBeTruthy();
  expect(await lineSays(view, "Checked existing Bots")).toBeTruthy();
  expect(await lineSays(view, "Saved a memory")).toBeTruthy();
  for (const identifier of [
    "copilotkit_load_skill",
    "list_bots",
    "remember_personal_fact",
  ])
    expect(view.queryByText(identifier)).toBeNull();
});

test("while one is still running, its line says what it is doing", async () => {
  const view = draw(
    [
      { id: "u1", role: "user", content: "Remember that I prefer mornings." },
      ...step("remember_personal_fact"),
    ],
    true,
  );
  expect(await view.findByText("Saving a memory")).toBeTruthy();
  expect(view.queryByText("remember_personal_fact")).toBeNull();
});

/*
 * A DRAWN INTERFACE IS THE ANSWER, NOT A STEP. The runtime offers `render_ui` when a conversation
 * can draw generated interfaces, and a live conversation once read "render_ui" above the trip budget
 * its Bot had just drawn. CopilotKit now hides the call itself ("the surface activity owns the
 * UX") with a renderer that draws an empty fragment, which left an empty row, and a stray gap, above
 * every drawn answer. The call has no row at all: the interface is what the person sees.
 */
test("a drawing that drew is not a row of its own, and never reads as the tool's identifier", async () => {
  const view = draw([
    { id: "u1", role: "user", content: "Build a weekend trip budget." },
    ...step("render_ui", '{"status":"rendered","applied":2,"rejected":[]}'),
  ]);
  await view.findByText("After render_ui.");
  expect(
    view.container.querySelector('[data-message-id="call-render_ui"]'),
  ).toBeNull();
  expect(view.queryByText("Drew an interface")).toBeNull();
  expect(view.queryByText("render_ui")).toBeNull();
});

/*
 * READING HOW TO DRAW IS A STEP TOO. A run carries an index of what it can draw rather than the
 * whole guide, and a Bot reads the guide with `read_ui_guide` just before it draws. Offered by the
 * server beside `render_ui`, no OpenBot registration names it either, and its line would read
 * "read_ui_guide" above the interface. What it asked and read was written for the model.
 */
test("reading the drawing guide reads as getting ready to draw, not the tool's identifier", async () => {
  const view = draw([
    { id: "u1", role: "user", content: "Make me a moving checklist." },
    ...step("read_ui_guide", "## Generative UI\nCall `render_ui` to show UI."),
    ...step("render_ui", '{"status":"rendered","applied":2,"rejected":[]}'),
  ]);
  expect(await lineSays(view, "Got ready to draw")).toBeTruthy();
  // The drawing itself is the interface, not a line (above).
  expect(view.queryByText("Drew an interface")).toBeNull();
  expect(view.queryByText("read_ui_guide")).toBeNull();
  // The guide it read is the model's, never shown to the person.
  expect(view.queryByText(/Call `render_ui` to show UI/)).toBeNull();
});

/*
 * A NAME NOBODY LABELLED IS STILL A STEP. Seen on a live install: a Bot asked to search the web
 * first called `web_search`, a name it was never offered, and for its first seconds the line read
 * "web_search" and then "▸ web_search" before the real search joined it as "Search the web…". The
 * line is drawn the moment the call starts, before any of its arguments arrive, so its words have to
 * come from the name alone.
 */
/*
 * A DRAWING THAT DREW NOTHING DID NOT HAPPEN. Found by the stock AG-UI suite on a Google ADK agent:
 * it called `render_ui` with no operations beside a question, the runtime answered that nothing was
 * rendered, and the step read "Drew an interface" for an interface nobody saw.
 */
test("a drawing the runtime says drew nothing reads as not drawn", async () => {
  const view = draw([
    { id: "u1", role: "user", content: "Which seed variety do I mean?" },
    ...step(
      "render_ui",
      JSON.stringify({
        status: "error",
        applied: 0,
        calls: 0,
        rejected: [],
        reason:
          "operations must be a JSON array of A2UI operation objects; nothing was rendered",
      }),
    ),
  ]);
  expect(await view.findByText("Didn't draw an interface")).toBeTruthy();
  expect(view.queryByText("Drew an interface")).toBeNull();
  expect(view.queryByText("render_ui")).toBeNull();
});

test("a call to a name with no label reads in words from its first frame", async () => {
  const view = draw(
    [
      { id: "u1", role: "user", content: "Search the web for OpenBot." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "web_search", arguments: "" },
          },
        ],
      },
    ],
    true,
  );
  expect(await view.findByText("Web search")).toBeTruthy();
  expect(view.queryByText("web_search")).toBeNull();
});

test("once a call to a name with no label is answered, it still reads in words", async () => {
  const view = draw([
    { id: "u1", role: "user", content: "Search the web for OpenBot." },
    ...step("web_search", "Error: no tool by that name."),
  ]);
  expect(await lineSays(view, "Web search")).toBeTruthy();
  expect(view.queryByText("web_search")).toBeNull();
});

// While it is drawn, the surface shows its own progress; the call never reads as its identifier.
test("while the interface is still being drawn, the call is not a row and never reads as the tool's identifier", async () => {
  const view = draw(
    [
      { id: "u1", role: "user", content: "Build a weekend trip budget." },
      ...step("render_ui"),
    ],
    true,
  );
  await view.findByText("Build a weekend trip budget.");
  expect(
    view.container.querySelector('[data-message-id="call-render_ui"]'),
  ).toBeNull();
  expect(view.queryByText("render_ui")).toBeNull();
});
