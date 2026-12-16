import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider, useFrontendTool } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GALLERY as ACTIVITY } from "@/components/gallery/activity";
import { GALLERY as CARDS } from "@/components/gallery/cards";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { GALLERY as QUOTES } from "@/components/gallery/quote";
import { GALLERY as TABLES } from "@/components/gallery/table";
import { EscalationTool } from "@/lib/copilot/escalation-tool";
import { fittedArguments } from "@/lib/copilot/fitted-arguments";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { makeGalleryRender } from "@/lib/copilot/gallery-tools";
import { createGrantStore, type GrantStore } from "@/lib/copilot/grant-store";
import { queryClient } from "@/query-client";
import { perceivedText } from "./perceived-text";
import { settleReactWork } from "./settle-react-work";

/**
 * A card is drawn from its arguments in the shape it declared, whatever shape the model wrote them
 * in.
 *
 * On 13 December 2026 a Bot on OpenBot Cloud (1.2.21, web) asked a question with `parts` written as
 * a JSON string instead of a list. CopilotKit hands a card the arguments as parsed, unchecked, so
 * the question card's `parts.map` threw ("e.parts.map is not a function") and the call fell back
 * to its plain line. Models write lists and objects as JSON strings often enough that MCP servers
 * ship a fix for it; Claude Code and the AI SDK check every call against its schema. Here each case
 * is drawn by the real transcript, through the renderers the app registers, as the call streamed
 * and as a reloaded conversation has it.
 */

const originalFetch = globalThis.fetch;
const originalError = console.error;
/** What the cards' boundary logged: one line per card that threw. */
let failures: unknown[][] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
  console.error = (...args: unknown[]) => {
    if (String(args[0]).includes("failed to render")) failures.push(args);
    else originalError(...args);
  };
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  failures = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  console.error = originalError;
  GlobalRegistrator.unregister();
});

/** What the server answered the Cloud call: its parameter check refused `parts` as a string. */
const REFUSED = JSON.stringify(
  "That was not put to anybody: say what you need a person to answer.",
);

const PART = {
  header: "Apple colour",
  question: "Which colour of apple do you prefer?",
  options: ["Red", "Green"],
};
const DRAWN_PART =
  "Apple colour: Which colour of apple do you prefer? (Red, Green)";

/** A turn of one call, answered with `result`, or still without one. */
function turn(name: string, args: string, result?: string): Message[] {
  return [
    { id: "u1", role: "user", content: "Ask me which apple I like." },
    {
      id: "a1",
      role: "assistant",
      content: "I'll ask you now.",
      toolCalls: [
        { id: "call-1", type: "function", function: { name, arguments: args } },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: "t1",
            role: "tool" as const,
            toolCallId: "call-1",
            content: result,
          },
        ]),
  ];
}

function drawQuestion(messages: Message[], busy: boolean) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <EscalationTool />
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** A finished turn folds its steps: open every fold, as a person reading them would. */
async function openEveryFold(container: HTMLElement) {
  for (let round = 0; round < 5; round++) {
    await settleReactWork();
    const closed = [...container.querySelectorAll("details")].filter(
      (fold) => !fold.open,
    );
    if (closed.length === 0) return;
    for (const fold of closed) {
      const summary = fold.querySelector("summary");
      if (summary) fireEvent.click(summary);
    }
  }
}

const question = (parts: unknown) =>
  JSON.stringify({ question: "Which colour of apple do you prefer?", parts });

/** The shapes a model has sent, or can: each must draw the decision or leave it out, never throw. */
const SHAPES: [string, string, string | null][] = [
  // The call from OpenBot Cloud: the list written as a JSON string.
  [
    "the list written as a JSON string",
    question(JSON.stringify([PART])),
    DRAWN_PART,
  ],
  [
    "a decision's options written as a JSON string",
    question([{ ...PART, options: JSON.stringify(PART.options) }]),
    DRAWN_PART,
  ],
  ["one decision sent bare, not in a list", question(PART), null],
  ["the list as a sentence", question("Red or green?"), null],
  [
    "a decision's options as a sentence",
    question([{ ...PART, options: "Red or green" }]),
    "Apple colour: Which colour of apple do you prefer?",
  ],
];

for (const [shape, args, drawn] of SHAPES) {
  for (const [moment, busy, result] of [
    // As it is read back from the server, live or after a reload.
    ["once the server answered", false, REFUSED],
    ["while the Bot is still working", true, undefined],
  ] as const) {
    test(`a question with ${shape} is drawn as a question ${moment}`, async () => {
      const view = drawQuestion(turn("ask_person", args, result), busy);
      await openEveryFold(view.container);

      // The question as the card draws it, not the plain line a card that threw falls back to.
      expect(
        await view.findAllByText("Which colour of apple do you prefer?", {
          selector: "p",
        }),
      ).not.toHaveLength(0);
      const items = view.queryAllByRole("listitem");
      if (drawn === null) expect(items).toHaveLength(0);
      else expect(items.map((item) => item.textContent)).toEqual([drawn]);
      expect(failures).toEqual([]);
    });
  }
}

/** One gallery component registered as the app registers it. */
function Registered({
  component,
  store,
}: {
  component: GalleryComponent;
  store: GrantStore;
}) {
  const [render] = useState(() => makeGalleryRender(component, store));
  useFrontendTool({
    name: component.name,
    parameters: component.parameters,
    handler: async () => component.confirmation ?? "",
    render,
  } as Parameters<typeof useFrontendTool>[0]);
  return null;
}

const SHOWN = [...TABLES, ...ACTIVITY, ...CARDS, ...CHARTS, ...QUOTES].filter(
  (component) => component.preview !== undefined,
);

function drawShown(component: GalleryComponent, args: string) {
  const store = createGrantStore();
  store.set({
    grants: {
      status: "known",
      held: new Map([[component.name, component.description]]),
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <Registered component={component} store={store} />
        <ChatTranscript
          busy={false}
          messages={turn(component.name, args, component.confirmation ?? "")}
          restoring={false}
        />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/*
 * EVERY CARD, NOT ONLY THE QUESTION. Each gallery card with a preview, with every list and object
 * among its arguments written as a JSON string, draws exactly what it draws from the same call
 * written properly.
 */
for (const component of SHOWN) {
  const preview = component.preview as Record<string, unknown>;
  const encoded = Object.fromEntries(
    Object.entries(preview).map(([key, value]) => [
      key,
      typeof value === "object" && value !== null
        ? JSON.stringify(value)
        : value,
    ]),
  );
  if (JSON.stringify(encoded) === JSON.stringify(preview)) continue;

  test(`${component.title}: lists and objects written as JSON strings draw the same card`, async () => {
    const proper = drawShown(component, JSON.stringify(preview));
    await settleReactWork();
    // What a person reads of each: a decoration hidden from them draws on its own clock.
    const expected = perceivedText(proper.container);
    cleanup();

    const view = drawShown(component, JSON.stringify(encoded));
    await settleReactWork();
    expect(perceivedText(view.container)).toBe(expected);
    expect(failures).toEqual([]);
  });
}

/*
 * The rule itself, on what models send. Nothing changes for a call that already fits, or one still
 * streaming, so a card memoised on its arguments is not drawn again.
 */
test("arguments are fitted to the declared shape, and left alone when they fit", async () => {
  const { z } = await import("zod");
  const schema = z.object({
    title: z.string().optional(),
    count: z.number().optional(),
    tone: z.enum(["info", "warning"]).optional(),
    rows: z.array(z.object({ label: z.string() })).optional(),
  });

  const fits = '{"title":"Q4","rows":[{"label":"A"}]}';
  expect(fittedArguments(schema, fits)).toBe(fits);
  const streaming = '{"title":"Q4","rows":"[{\\"lab';
  expect(fittedArguments(schema, streaming)).toBe(streaming);

  expect(
    JSON.parse(
      fittedArguments(
        schema,
        JSON.stringify({
          title: 42,
          count: "3",
          tone: "loud",
          rows: JSON.stringify([{ label: "A" }, "B", { label: "C" }]),
          extra: "kept",
        }),
      ),
    ),
  ).toEqual({
    title: "42",
    count: 3,
    rows: [{ label: "A" }, { label: "C" }],
    extra: "kept",
  });

  // A field sent as null where it may only be left out is left out.
  expect(JSON.parse(fittedArguments(schema, '{"title":null}'))).toEqual({});
  // Arguments that are not an object at all are drawn as none.
  expect(JSON.parse(fittedArguments(schema, '"just words"'))).toEqual({});
  // A renderer registered without a schema is handed the call as it came.
  expect(fittedArguments(undefined, '{"a":"[1]"}')).toBe('{"a":"[1]"}');
});
