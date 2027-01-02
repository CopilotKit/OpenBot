import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { frameBrief } from "@openbot/shared/orchestration";
import { dateTimeFormat } from "@openbot/shared/time-text";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Composer } from "@/components/channels/composer/composer";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { quoted } from "@/lib/hotkeys/type-to-focus";
import { dayStarts, withArrivalTimes } from "@/lib/message-time";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { type BotTask, taskListQueryOptions } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * THE NEW DESIGN'S MESSAGE TOOLS, AS A PERSON USES THEM.
 *
 * Under a Bot's answer: Copy reply, Quote reply (only while there is a message box the person can
 * write in), and More reply options, which holds Report a problem with this response. Beside the
 * person's own message: Copy your message. Day labels over the first message of each day. And the
 * jump to the latest message, named "New update" once something has landed below while the person
 * read further up, which hands the keyboard back to the transcript.
 *
 * Everything below `fetch` and the clipboard is real: the transcript, the message box, the query
 * cache, the router. The switch for the new design is set as the server says it.
 */

const PRODUCT_EVENTS = "/api/v2/organizations/default/product-events";
const originalFetch = globalThis.fetch;
let events: unknown[] = [];
let copied: string[] = [];

const CAPABILITIES: DeploymentCapabilities = {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  bugReports: true,
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
});
beforeEach(() => {
  queryClient.clear();
  events = [];
  copied = [];
  setCurrentOrganization("default");
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), CAPABILITIES);
  document.documentElement.dataset.redesign = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(PRODUCT_EVENTS)) {
        events.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 204 });
      }
      return Response.json(
        { title: "Not here.", status: 404 },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setSystemTime();
  delete document.documentElement.dataset.redesign;
  setCurrentOrganization(undefined);
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const THREAD = "thread-tools";

const CONVERSATION: Message[] = [
  { id: "ask-1", role: "user", content: "What is on my calendar?" },
  {
    id: "reply-1",
    role: "assistant",
    content: "You have nothing booked today.\n\nEnjoy the quiet.",
  },
  { id: "ask-2", role: "user", content: "And tomorrow?" },
  { id: "reply-2", role: "assistant", content: "Tomorrow is free." },
];

/** The app around the transcript: its query client and a router, as the conversation has. */
function inApp(node: ReactNode) {
  const root = createRootRoute({ component: () => <>{node}</> });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/channel/main"] }),
  });
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
}

async function flush() {
  await act(async () => {});
}

const box = (container: HTMLElement) =>
  container.querySelector(
    '[data-slot="composer-input"] [role="textbox"]',
  ) as HTMLElement;

describe("a message's tools", () => {
  test("each reply has Copy reply and More reply options, the person's own message Copy your message; shown on hover or focus", async () => {
    const view = render(
      inApp(<ChatTranscript messages={CONVERSATION} threadId={THREAD} />),
    );
    const copyReply = await view.findAllByRole("button", {
      name: "Copy reply",
    });
    expect(copyReply).toHaveLength(2);
    expect(
      view.getAllByRole("button", { name: "More reply options" }),
    ).toHaveLength(2);
    expect(
      view.getAllByRole("button", { name: "Copy your message" }),
    ).toHaveLength(2);
    // Today's toolbar is not drawn beside them.
    expect(view.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(view.queryByRole("button", { name: "Response options" })).toBeNull();

    /*
     * As the design shows them: every reply's tools, the newest's too, show under a mouse, for the
     * keyboard, or after a tap on a touch screen, and keep their room while hidden. The browser test
     * (message-tools-layout.test.tsx) shows each one happening.
     */
    const rows = copyReply.map((button) =>
      button.closest("[data-reply-actions]"),
    );
    for (const row of rows) {
      expect(row?.className).toContain("opacity-0");
      expect(row?.className).toContain(
        "[@media(hover:hover)_and_(pointer:fine)]:group-hover/message:opacity-100",
      );
      expect(row?.className).toContain(
        "group-data-[tools-open]/message:opacity-100",
      );
      expect(row?.className).toContain("has-focus-visible:opacity-100");
    }
    expect(rows[1]?.className).toBe(rows[0]?.className);
    const own = view
      .getAllByRole("button", { name: "Copy your message" })[0]
      ?.closest('[data-slot="own-message-copy"]');
    expect(own?.className).toContain("opacity-0");
    expect(own?.className).toContain(
      "group-data-[tools-open]/message:opacity-100",
    );
    expect(own?.className).toContain("focus-within:opacity-100");

    // More reply options holds the report, as Response options did.
    const more = view.getAllByRole("button", { name: "More reply options" })[1];
    if (!more) throw new Error("No More reply options");
    fireEvent.click(more);
    expect(
      await view.findByRole("menuitem", {
        name: "Report a problem with this response",
      }),
    ).toBeTruthy();
  });

  test("Copy reply copies the reply's words and records the copy; Copy your message copies what was typed and records nothing", async () => {
    const view = render(
      inApp(<ChatTranscript messages={CONVERSATION} threadId={THREAD} />),
    );
    const [first] = await view.findAllByRole("button", { name: "Copy reply" });
    if (!first) throw new Error("No Copy reply");
    fireEvent.click(first);
    await flush();
    expect(copied).toEqual([
      "You have nothing booked today.\n\nEnjoy the quiet.",
    ]);
    await waitFor(() =>
      expect(events).toEqual([
        {
          kind: "result_copied",
          threadId: THREAD,
          messageId: "reply-1",
          surface: "web",
        },
      ]),
    );

    const [mine] = view.getAllByRole("button", { name: "Copy your message" });
    if (!mine) throw new Error("No Copy your message");
    fireEvent.click(mine);
    await flush();
    expect(copied.at(-1)).toBe("What is on my calendar?");
    expect(events).toHaveLength(1);
  });

  test("Quote reply puts the reply's first line in the message box as a quote, the caret after it", async () => {
    const view = render(
      inApp(
        <>
          <ChatTranscript messages={CONVERSATION} threadId={THREAD} />
          <Composer onSubmit={async () => {}} takesPageTyping />
        </>,
      ),
    );
    const quote = await view.findAllByRole("button", { name: "Quote reply" });
    expect(quote).toHaveLength(2);
    fireEvent.click(quote[0] as HTMLElement);
    await flush();
    const written = box(view.container);
    // The reply's first line, as the design quotes it; the rest stays in the conversation.
    expect(written.textContent).toContain("> You have nothing booked today.");
    expect(written.textContent).not.toContain("Enjoy the quiet.");
    expect(document.activeElement).toBe(written);
    // A second quote goes after what is there, on its own line.
    fireEvent.click(quote[1] as HTMLElement);
    await flush();
    const text = written.textContent ?? "";
    expect(text.indexOf("> Tomorrow is free.")).toBeGreaterThan(
      text.indexOf("> You have nothing booked today."),
    );
  });

  test("Quote reply isn't offered while the message box is locked, or where there is none", async () => {
    // A locked box: a conversation the person can't write in now.
    const locked = render(
      inApp(
        <>
          <ChatTranscript messages={CONVERSATION} threadId={THREAD} />
          <Composer disabled onSubmit={async () => {}} takesPageTyping />
        </>,
      ),
    );
    await locked.findAllByRole("button", { name: "Copy reply" });
    expect(locked.queryByRole("button", { name: "Quote reply" })).toBeNull();
    cleanup();

    // No box at all: a subthread a Bot drives, where its driving line stands in the box's place.
    const driven = render(
      inApp(<ChatTranscript messages={CONVERSATION} threadId={THREAD} />),
    );
    await driven.findAllByRole("button", { name: "Copy reply" });
    expect(driven.queryByRole("button", { name: "Quote reply" })).toBeNull();
  });

  test("a quote is the first line with words, marked, and leaves a line for the answer", () => {
    expect(quoted("One.\nMore.\n\nTwo.\n")).toBe("> One.\n\n");
    expect(quoted("\n\n  Here it is.  \nAnd more.")).toBe("> Here it is.\n\n");
    expect(quoted("Just this.")).toBe("> Just this.\n\n");
  });
});

describe("sent by a Bot", () => {
  const LEDGER: AgentProfile = {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id: "ledger",
    name: "Ledger",
    title: "Finance",
    roleDescription: "Keeps the books.",
    avatarSeed: "ledger",
    finish: "gold",
    visibility: "private",
    endpoint: null,
    builtIn: false,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
  };
  const TASK: BotTask = {
    id: "task-1",
    agentId: LEDGER.id,
    channelId: "sub-1",
    threadId: THREAD,
    title: "Draft the pricing page",
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originChannelId: "main-ledger",
    status: "working",
    failure: null,
    failedAt: null,
    next: null,
    resolvedAt: null,
    createdAt: "2026-12-30T10:00:00.000Z",
    updatedAt: "2026-12-30T10:00:00.000Z",
  };

  test("the request a Bot sent to start its work is drawn as the Bot's, in its saved finish, with the way back", async () => {
    queryClient.setQueryData(agentListQueryOptions().queryKey, [LEDGER]);
    queryClient.setQueryData(taskListQueryOptions().queryKey, [TASK]);
    const view = render(
      inApp(
        <ChatTranscript
          messages={[
            {
              id: "brief",
              role: "user",
              content: frameBrief("Draft the pricing page."),
            },
          ]}
          threadId={THREAD}
        />,
      ),
    );
    const sent = await view.findByRole("group", { name: "Sent by Ledger" });
    expect(sent.getAttribute("data-finish")).toBe("gold");
    expect(sent.textContent).toContain("Draft the pricing page.");
    const back = await view.findByRole("link", { name: "sent by Ledger" });
    expect(back.getAttribute("href")).toBe("/channel/main-ledger");
    // Not the person's: no Copy your message, no person's bubble.
    expect(
      view.queryByRole("button", { name: "Copy your message" }),
    ).toBeNull();
  });
});

describe("day labels", () => {
  /*
   * The clock is pinned to noon on Thursday 31 December 2026, local time, so "Today" and
   * "Yesterday" are that Thursday and Wednesday 30 December, whenever this runs.
   */
  const NOW = new Date(2026, 11, 31, 12, 0);
  const at = (day: number, hour: number) =>
    new Date(2026, 11, day, hour, 0).toISOString();

  test("each day starts with its label: the date, Yesterday, Today", async () => {
    setSystemTime(NOW);
    const view = render(
      inApp(
        <ChatTranscript
          messages={[
            {
              id: "a",
              role: "user",
              content: "Plan the offsite",
              createdAt: at(15, 9),
            } as Message,
            {
              id: "b",
              role: "assistant",
              content: "Here is a plan.",
              createdAt: at(15, 9),
            } as Message,
            {
              id: "c",
              role: "user",
              content: "Book the venue",
              createdAt: at(30, 16),
            } as Message,
            {
              id: "d",
              role: "assistant",
              content: "Booked.",
              createdAt: at(30, 16),
            } as Message,
            {
              id: "e",
              role: "user",
              content: "Send the invites",
              createdAt: at(31, 10),
            } as Message,
          ]}
          threadId={THREAD}
        />,
      ),
    );
    await view.findByText("Send the invites");
    const labels = view.getAllByRole("separator");
    // In the reader's locale, written as the app writes every date (`@openbot/shared/time-text`).
    const december15 = dateTimeFormat({
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(new Date(2026, 11, 15));
    expect(labels.map((label) => label.getAttribute("aria-label"))).toEqual([
      december15,
      "Yesterday",
      "Today",
    ]);
    // Over the first message of its day.
    const rowOf = (label: HTMLElement) =>
      label.closest("[data-message-id]")?.getAttribute("data-message-id");
    expect(labels.map(rowOf)).toEqual(["a", "c", "e"]);
  });

  test("a new one-Bot chat starts Today over its first message, sent while it is open, though nothing has a stored time yet", async () => {
    /*
     * FOUND ON STAGING (1.5, candidate 237): no "Today" over anything, even in a new one-Bot chat.
     * What lands while the chat is open has no stored time until the store is read again, and the
     * day label started no day before a row with one.
     */
    setSystemTime(NOW);
    // The open chat: its messages arrive as the person sends and the Bot answers.
    let arrive: (messages: Message[]) => void = () => {};
    function OpenChat() {
      const [messages, setMessages] = useState<Message[]>([]);
      arrive = setMessages;
      return <ChatTranscript messages={messages} threadId={THREAD} />;
    }
    const view = render(inApp(<OpenChat />));
    await flush();
    act(() =>
      arrive([{ id: "first", role: "user", content: "Plan the offsite" }]),
    );
    await view.findByText("Plan the offsite");
    act(() =>
      arrive([
        { id: "first", role: "user", content: "Plan the offsite" },
        { id: "answer", role: "assistant", content: "Here is a plan." },
      ]),
    );
    await view.findByText("Here is a plan.");
    const labels = view.getAllByRole("separator");
    expect(labels.map((label) => label.getAttribute("aria-label"))).toEqual([
      "Today",
    ]);
    expect(
      labels[0]?.closest("[data-message-id]")?.getAttribute("data-message-id"),
    ).toBe("first");
  });

  test("a row that arrives at the end while open is timed now; one read in above, and history with no time, stay untimed", () => {
    const opened = withArrivalTimes(
      [{ id: "old" }, { id: "older" }],
      null,
      NOW,
    );
    const later = withArrivalTimes<{ id: string; createdAt?: string }>(
      [{ id: "earlier-page" }, { id: "old" }, { id: "older" }, { id: "new" }],
      opened.arrivals,
      NOW,
    );
    expect(later.rows.map((row) => [row.id, row.createdAt])).toEqual([
      ["earlier-page", undefined],
      ["old", undefined],
      ["older", undefined],
      ["new", NOW.toISOString()],
    ]);
  });

  test("a message with no time of its own after one with a time was written now; before any, it starts nothing, and the first time under it marks no day", () => {
    expect([
      ...dayStarts(
        [
          { id: "old" },
          { id: "yesterday", createdAt: at(30, 16) },
          { id: "live" },
        ],
        NOW,
      ),
    ]).toEqual([["live", "Today"]]);
  });

  /*
   * FOUND ON STAGING 348 (1 Jan 2027): after Hand back, a job's thread showed "Today" between the Bot's
   * steps and its answer, everything in it written that day. The thread was open while the job ran, so
   * what it held had no stored time; the answer, timed as it arrived, was the first row with a day,
   * and the label marked the day becoming known, not a day that changed. And a thread drawn again
   * from the run after Hand back loses the times its rows had. Both shapes, live and after a reload.
   */
  describe("a job's thread carried on after Hand back", () => {
    const BRIEF = {
      id: "brief",
      role: "user",
      content: "Run pwd",
    } as Message;
    const STEP = {
      id: "step",
      role: "assistant",
      content: "Running pwd on my computer.",
    } as Message;
    const ANSWER = {
      id: "answer",
      role: "assistant",
      content: "pwd printed /workspace.",
    } as Message;
    const timed = (message: Message, hour: number) =>
      ({ ...message, createdAt: at(31, hour) }) as unknown as Message;

    /** The thread open, then the job carried on: each step's messages as the transcript gets them. */
    async function labelsAfter(steps: Message[][]) {
      setSystemTime(NOW);
      let arrive: (messages: Message[]) => void = () => {};
      function OpenThread() {
        const [messages, setMessages] = useState<Message[]>(steps[0] ?? []);
        arrive = setMessages;
        return <ChatTranscript messages={messages} threadId={THREAD} />;
      }
      const view = render(inApp(<OpenThread />));
      await view.findByText("Run pwd");
      for (const next of steps.slice(1)) act(() => arrive(next));
      await view.findByText("pwd printed /workspace.");
      await flush();
      return view.queryAllByRole("separator").map((label) => ({
        day: label.getAttribute("aria-label"),
        over: label
          .closest("[data-message-id]")
          ?.getAttribute("data-message-id"),
      }));
    }

    test("opened while the job ran, nothing timed: the answer that lands draws no day over it", async () => {
      expect(
        await labelsAfter([
          [BRIEF, STEP],
          [BRIEF, STEP, ANSWER],
        ]),
      ).toEqual([]);
    });

    test("timed, then drawn again from the run without its times: one Today, over the first message, as after a reload", async () => {
      const reloaded = await labelsAfter([
        [timed(BRIEF, 9), timed(STEP, 9), timed(ANSWER, 9)],
      ]);
      expect(reloaded).toEqual([{ day: "Today", over: "brief" }]);
      cleanup();
      expect(
        await labelsAfter([
          [timed(BRIEF, 9), timed(STEP, 9)],
          [BRIEF, STEP],
          [BRIEF, STEP, ANSWER],
        ]),
      ).toEqual(reloaded);
    });
  });
});

describe("the jump to the latest message", () => {
  const viewport = (container: HTMLElement) =>
    container.querySelector(
      '[data-slot="message-scroller-viewport"]',
    ) as HTMLElement;
  const jump = (container: HTMLElement) =>
    container.querySelector(
      '[data-slot="message-scroller-button"]',
    ) as HTMLElement;

  test("says New update when a message lands while the person reads further up, and names the transcript it jumps in", async () => {
    // Drawn again in place as messages land, so only the query client around it.
    const draw = (messages: Message[]) => (
      <QueryClientProvider client={queryClient}>
        <ChatTranscript
          label="Messages"
          messages={messages}
          restoring={false}
        />
      </QueryClientProvider>
    );
    const view = render(draw(CONVERSATION));
    await view.findByText("Tomorrow is free.");
    expect(jump(view.container).getAttribute("aria-label")).toBe(
      "Jump to the latest message",
    );

    // The person moves up the page: nothing new yet.
    fireEvent.wheel(viewport(view.container), { deltaY: -100 });
    expect(jump(view.container).getAttribute("aria-label")).toBe(
      "Jump to the latest message",
    );

    // A message lands below.
    view.rerender(
      draw([
        ...CONVERSATION,
        { id: "reply-3", role: "assistant", content: "Also, lunch at noon." },
      ]),
    );
    await view.findByText("Also, lunch at noon.");
    const button = jump(view.container);
    expect(button.getAttribute("aria-label")).toBe(
      "New update. Jump to the latest message",
    );
    expect(button.getAttribute("aria-controls")).toBe(
      viewport(view.container).id,
    );

    /*
     * Following again (here, by sending), nothing is new. Pressing the jump, and where the keyboard
     * goes, is in message-tools-layout.test.tsx: the button only acts where there is a page to
     * scroll, which needs a real browser's layout.
     */
    view.rerender(
      draw([
        ...CONVERSATION,
        { id: "reply-3", role: "assistant", content: "Also, lunch at noon." },
        { id: "ask-3", role: "user", content: "Thanks." },
      ]),
    );
    await view.findByText("Thanks.");
    expect(viewport(view.container).getAttribute("data-following")).toBe(
      "true",
    );
    expect(jump(view.container).getAttribute("aria-label")).toBe(
      "Jump to the latest message",
    );
  });
});
