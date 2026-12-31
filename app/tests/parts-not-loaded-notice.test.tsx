import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { Observable } from "rxjs";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import {
  partsNotLoadedFixes,
  partsNotLoadedLine,
  partsNotLoadedNext,
  usePartsNotLoaded,
} from "@/lib/copilot/parts-not-loaded";
import { queryClient } from "@/query-client";
import type { PartNotLoadedRead } from "@openbot/shared/parts-not-loaded";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHEN PART OF A BOT DIDN'T LOAD AS ITS RUN STARTED, THE CONVERSATION SAYS WHICH, ABOVE THE ANSWER,
 * WITH THE WAY TO THE SCREEN THAT SETS IT UP, AND STILL SAYS SO AFTER A RELOAD.
 *
 * A run goes on without an optional part that failed to load or took too long, and says so in plain
 * AG-UI: CUSTOM `openbot.parts-not-loaded` `{ parts: [{ part, reason }] }`, before anything the Bot
 * says. Any Bot may send it, so a Bot connected over AG-UI that sends it gets the same note. Claude
 * Code goes on without an MCP server that failed to connect and says so, with the way to reconnect.
 *
 * Fed through a real AG-UI agent, the subscriber the conversation screen uses, and the real
 * transcript. A reload replays the stored events through a new agent, which is what is done here.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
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
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

type Ids = { threadId: string; runId: string };

/** The run as the server sends it: parts said not loaded, then the answer. */
function answeredWithout(value: unknown) {
  return (ids: Ids): BaseEvent[] =>
    [
      { type: EventType.RUN_STARTED, ...ids },
      { type: EventType.CUSTOM, name: "openbot.parts-not-loaded", value },
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: "a1",
        role: "assistant",
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "a1",
        delta: "Here is your week.",
      },
      { type: EventType.TEXT_MESSAGE_END, messageId: "a1" },
      { type: EventType.RUN_FINISHED, ...ids },
    ] as unknown as BaseEvent[];
}

/** Everything loaded: the run as it was before. */
function answered(ids: Ids): BaseEvent[] {
  return answeredWithout(null)(ids).filter(
    (event) => event.type !== EventType.CUSTOM,
  );
}

class ScriptedBot extends AbstractAgent {
  constructor(private readonly script: (ids: Ids) => BaseEvent[]) {
    super({
      agentId: "bot",
      threadId: "thread-1",
      initialMessages: [
        { id: "u1", role: "user", content: "What's on my week?" },
      ],
    });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of this.script({
        threadId: input.threadId,
        runId: input.runId,
      }))
        subscriber.next(event);
      subscriber.complete();
    });
  }
}

function Conversation({ agent }: { agent: ScriptedBot }) {
  const partsNotLoaded = usePartsNotLoaded(agent);
  const [messages, setMessages] = useState<Message[]>(() => [
    ...agent.messages,
  ]);
  useEffect(() => {
    const subscription = agent.subscribe({
      onMessagesChanged: ({ messages: now }) => setMessages([...now]),
    });
    return () => subscription.unsubscribe();
  }, [agent]);
  return (
    <ChatTranscript
      messages={messages}
      partsNotLoaded={partsNotLoaded}
      restoring={false}
    />
  );
}

async function openAndRun(agent: ScriptedBot) {
  const rootRoute = createRootRoute({
    component: () => (
      <CopilotKitProvider>
        <Conversation agent={agent} />
      </CopilotKitProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(() => view.getByText("What's on my week?"));
  await act(async () => {
    await agent.runAgent().catch(() => undefined);
  });
  return view;
}

const APPS_AND_SKILLS = {
  parts: [
    { part: "apps", reason: "failed" },
    { part: "skills", reason: "slow" },
  ],
};

test("an answer given without parts of the Bot has OpenBot's note above it, with the screens that set them up, and keeps it after a reload", async () => {
  let view = await openAndRun(
    new ScriptedBot(answeredWithout(APPS_AND_SKILLS)),
  );
  const note = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(note.getAttribute("data-row")).toBe("parts-not-loaded");
  expect(note.textContent).toContain(
    "The Bot went on without its connectors and its skills, because they didn't load. It tries again with your next message. If this keeps happening, check the connection in Connectors.",
  );
  const links = [...note.querySelectorAll("a")].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);
  expect(links).toEqual([
    ["Open Connectors", "/connections"],
    ["Open Skills", "/skills"],
  ]);
  // Above the answer, not under it.
  const answer = await waitFor(() => view.getByText("Here is your week."));
  expect(
    note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  cleanup();

  // A reload: the stored events replayed through a new agent, as the join replays them.
  view = await openAndRun(new ScriptedBot(answeredWithout(APPS_AND_SKILLS)));
  await waitFor(() => view.getByText("Here is your week."));
  expect(
    view
      .getAllByRole("note", { name: "Note from OpenBot" })
      .map((n) => n.getAttribute("data-row")),
  ).toEqual(["parts-not-loaded"]);
});

/** A run whose Notion call found Notion down: the call, its failure, the note, then the answer. */
function notionDown(ids: Ids): BaseEvent[] {
  return [
    { type: EventType.RUN_STARTED, ...ids },
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: "c1",
      toolCallName: "NOTION_SEARCH_PAGES",
      parentMessageId: "a0",
    },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: "c1", delta: "{}" },
    { type: EventType.TOOL_CALL_END, toolCallId: "c1" },
    {
      type: EventType.TOOL_CALL_RESULT,
      messageId: "r1",
      toolCallId: "c1",
      content: "The app had a temporary problem.",
    },
    {
      type: EventType.CUSTOM,
      name: "openbot.parts-not-loaded",
      value: { parts: [{ part: "apps", reason: "failed", name: "Notion" }] },
    },
    { type: EventType.TEXT_MESSAGE_START, messageId: "a1", role: "assistant" },
    {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: "a1",
      delta: "Here is your week.",
    },
    { type: EventType.TEXT_MESSAGE_END, messageId: "a1" },
    { type: EventType.RUN_FINISHED, ...ids },
  ] as unknown as BaseEvent[];
}

test("an app the Bot couldn't reach during the run is named above what it says next, with the way to Apps, and after a reload", async () => {
  for (const _load of ["live", "reload"]) {
    const view = await openAndRun(new ScriptedBot(notionDown));
    const note = await waitFor(() =>
      view.getByRole("note", { name: "Note from OpenBot" }),
    );
    expect(note.textContent).toContain(
      "The Bot couldn't reach Notion, so it went on without it. It tries again with your next message. If this keeps happening, check the connection in Connectors.",
    );
    expect(
      [...note.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    ).toEqual(["/connections"]);
    const answer = await waitFor(() => view.getByText("Here is your week."));
    expect(
      note.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    cleanup();
  }
});

test("a run where everything loaded draws no note", async () => {
  const view = await openAndRun(new ScriptedBot(answered));
  await waitFor(() => view.getByText("Here is your week."));
  expect(view.queryByRole("note", { name: "Note from OpenBot" })).toBeNull();
});

test("a part or a reason this app doesn't know yet, as a later server or a connected Bot may send, still reads plainly", async () => {
  const view = await openAndRun(
    new ScriptedBot(
      answeredWithout({
        parts: [{ part: "calendar_cache", reason: "throttled" }],
      }),
    ),
  );
  const note = await waitFor(() =>
    view.getByRole("note", { name: "Note from OpenBot" }),
  );
  expect(note.textContent).toContain(
    "The Bot went on without part of what it usually has, because it didn't load. It tries again with your next message, so there's nothing you need to do.",
  );
  // Nothing to open for a part with no screen of its own.
  expect(note.querySelectorAll("a")).toHaveLength(0);
});

test("one part is said as one thing or several, as its name is", () => {
  const said = (part: PartNotLoadedRead["part"]) =>
    partsNotLoadedLine([{ part, reason: "failed" }]);
  expect(said("skills")).toBe(
    "The Bot went on without its skills, because they didn't load.",
  );
  for (const part of ["instructions", "apps", "tools"] as const)
    expect(said(part)).toEndWith(", because they didn't load.");
  for (const part of ["memory", "computer", "profile"] as const)
    expect(said(part)).toEndWith(", because it didn't load.");
});

test("only a connector, named or not, alone or with other parts, asks the person to check it if it goes on", () => {
  const nothingToDo =
    "It tries again with your next message, so there's nothing you need to do.";
  const check =
    "It tries again with your next message. If this keeps happening, check the connection in Connectors.";
  for (const part of [
    "instructions",
    "memory",
    "skills",
    "computer",
    "profile",
    "tools",
    "other",
  ] as const)
    for (const reason of ["failed", "slow"] as const) {
      expect(partsNotLoadedNext([{ part, reason }])).toBe(nothingToDo);
      expect(
        partsNotLoadedNext([
          { part, reason },
          { part: "apps", reason },
        ]),
      ).toBe(check);
    }
  expect(
    partsNotLoadedNext([{ part: "apps", reason: "slow", name: "Linear" }]),
  ).toBe(check);
});

test("the note's words for one part, every part slow, and each screen once", () => {
  expect(partsNotLoadedLine([{ part: "memory", reason: "slow" }])).toBe(
    "The Bot went on without your memory, because it took too long to load.",
  );
  expect(
    partsNotLoadedLine([
      { part: "instructions", reason: "slow" },
      { part: "profile", reason: "slow" },
      { part: "computer", reason: "slow" },
    ]),
  ).toBe(
    "The Bot went on without your instructions, what it knows about you and its computer, because they took too long to load.",
  );
  expect(
    partsNotLoadedLine([
      { part: "memory", reason: "failed" },
      { part: "apps", reason: "failed", name: "Notion" },
      { part: "apps", reason: "slow", name: "Linear" },
    ]),
  ).toBe(
    "The Bot went on without your memory, because it didn't load. The Bot couldn't reach Notion and Linear, so it went on without them.",
  );
  expect(
    partsNotLoadedLine([{ part: "apps", reason: "slow", name: "Linear" }]),
  ).toBe("Linear didn't answer in time, so the Bot went on without it.");
  expect(
    partsNotLoadedFixes([
      { part: "instructions", reason: "failed" },
      { part: "profile", reason: "failed" },
      { part: "tools", reason: "failed" },
      { part: "computer", reason: "slow" },
    ]),
  ).toEqual([
    { label: "Open Settings", to: "/settings" },
    { label: "Open Computer", to: "/settings/computer" },
  ]);
});
