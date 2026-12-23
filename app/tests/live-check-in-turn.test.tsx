import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  frameLiveCheckIn,
  LIVE_CHECK_IN_FRAME,
} from "@openbot/shared/live-check-in";
import { PLAN_SAVED, UPDATE_PLAN_TOOL } from "@openbot/shared/plan";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { latestPlanPerTurn } from "@/components/channels/plan-turns";
import {
  isPersonSentMessage,
  turnsOf,
} from "@/components/channels/transcript-turns";
import { withRefusedTurns } from "@/lib/channels/refused-turns";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * A check-in the person is watching (a Chief of Staff's first look, live in its conversation) opens
 * with a frame the server writes as the turn's message. Nobody typed it, so the transcript draws a
 * small line saying what is happening, never the frame or the instruction under it as the person's
 * bubble, and every place that tells the person's own messages apart treats it as a routine firing.
 */

let originalFetch: typeof fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  // The runtime as the app reaches it: it answers what it is, and nothing here asks it more.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/check-in-items/item-2"))
        return Response.json({ checkInItem: REPLIED_ITEM });
      return url.endsWith("/info")
        ? Response.json({ version: "fixture", agents: {}, mode: "sse" })
        : Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
});
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The item a reply on its own page started from, as getCheckInItem answers it. */
const REPLIED_ITEM = {
  id: "item-2",
  botId: "bot-inbox",
  checkInId: "check-1",
  title: "Acme renews in 9 days and their last email has no reply",
  detail:
    "Dana at Acme asked on Tuesday whether the renewal can move to annual billing.",
  sourceApp: "Gmail",
  sourceRef: null,
  sourceLink: "https://mail.google.com/mail/u/0/#inbox/acme",
  status: "started",
  pingId: null,
  deliveredAt: null,
  resolvedAt: "2026-12-21T09:00:00.000Z",
  createdAt: "2026-12-21T08:00:00.000Z",
  feedback: null,
  conversationId: "conv-acme",
  nextSteps: ["Draft a reply saying yes"],
  replyBotId: "bot-inbox",
  foundBy: "Watching my inbox",
};

const INSTRUCTION =
  "Ask every Bot you cover what it found since yesterday, and raise what needs the person.";
const FRAMED = frameLiveCheckIn(INSTRUCTION);

test("the transcript draws a live check-in as a small line, never the frame or its instruction", async () => {
  const messages: Message[] = [
    { id: "live-1", role: "user", content: FRAMED },
    { id: "reply-1", role: "assistant", content: "Here are 2 things." },
  ];
  const view = render(<ChatTranscript messages={messages} />);
  await settleReactWork();
  expect(
    view.getByText(
      "Looking across your connectors and Bots for what needs you.",
    ),
  ).toBeTruthy();
  const text = view.container.textContent ?? "";
  expect(text).not.toContain(INSTRUCTION);
  expect(text).not.toContain(LIVE_CHECK_IN_FRAME[0]);
  // Drawn on the Bot's side, as a routine's firing is, not as the person's bubble.
  const line = view.container.querySelector('[data-slot="live-check-in"]');
  expect(line).toBeTruthy();
});

/*
 * NOTHING IN A PERSON'S NAME THEY DIDN'T TYPE (David, 2026-12-08). A check-in, Work on it and a
 * routine now send the Bot its instruction hidden, and the conversation holds only what the Bot says
 * and the app's own line for what started it. The conversations above are from before, and still
 * read as they did.
 */
test("a live check-in now: only the Bot's message, with no bubble in the person's name", async () => {
  const messages: Message[] = [
    {
      id: "reply-1",
      role: "assistant",
      content: "Here are 2 things I can take care of:",
    },
  ];
  const view = render(<ChatTranscript messages={messages} />);
  await settleReactWork();
  expect(view.getByText("Here are 2 things I can take care of:")).toBeTruthy();
  expect(
    view.container.querySelector('[data-slot="live-check-in"]'),
  ).toBeNull();
  expect(view.container.textContent ?? "").not.toContain(INSTRUCTION);
});

test("Work on it opens with the item as a chip of the app's, then the Bot's own words; a routine with its Routine ran line", async () => {
  const messages: Message[] = [
    {
      id: "turn-origin:work",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: {
        kind: "item",
        itemId: "item-1",
        title: "Confirm Friday's review with Dana",
      },
    },
    {
      id: "reply-1",
      role: "assistant",
      content: "I'm picking up Friday's review with Dana.",
    },
    {
      id: "turn-origin:routine",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: { kind: "routine", instruction: "Sum up my unread mail." },
    },
    { id: "reply-2", role: "assistant", content: "3 unread, none urgent." },
  ] as Message[];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChatTranscript messages={messages} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await settleReactWork();
  const chip = view.container.querySelector(
    '[data-slot="turn-origin"][data-kind="item"]',
  );
  expect(chip?.textContent).toContain("Confirm Friday's review with Dana");
  expect(
    view.getByText("I'm picking up Friday's review with Dana."),
  ).toBeTruthy();
  expect(view.getByText("Routine ran.")).toBeTruthy();
  expect(view.getByText("Sum up my unread mail.")).toBeTruthy();
  // Nothing of the person's: no turn starts on the rail, and no person's bubble.
  expect(view.container.querySelector('[data-role="user"]')).toBeNull();
});

/*
 * A reply on an item's own page (docs/proactivity.md, "Your Tasks list") starts the conversation:
 * it opens with the item as the Bot's message the page showed, then the person's reply in their own
 * words, which they did type, then the Bot's answer.
 */
test("a turn started from a reply shows the item's message and the reply as the person's words", async () => {
  const messages: Message[] = [
    {
      id: "turn-origin:reply",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: {
        kind: "item",
        itemId: "item-2",
        title: REPLIED_ITEM.title,
        reply: "Draft a reply saying yes",
      },
    },
    {
      id: "answer-1",
      role: "assistant",
      content: "Here's a draft saying yes.",
    },
  ] as Message[];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChatTranscript messages={messages} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await view.findByText(/Dana at Acme asked on Tuesday/);
  const reply = view.container.querySelector('[data-slot="turn-origin-reply"]');
  expect(reply?.textContent).toBe("Draft a reply saying yes");
  expect(view.getByText("Here's a draft saying yes.")).toBeTruthy();
});

/*
 * The rest of decision 19's turns nobody typed (David, 2026-12-08): a task the Bot handed off, an
 * ask from another Bot, a follow-up the Bot scheduled and a goal. Each used to open with a bubble in
 * the person's name holding the Bot's brief or the server's words to the model; the e2e run showed a
 * delegated task opening with one. Now each opens with the app's own line, and the Bot speaks next.
 */
test("a task handed off, another Bot's ask, a follow-up and a goal each open with the app's own line, never a bubble in the person's name", async () => {
  const messages: Message[] = [
    {
      id: "turn-origin:task",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: { kind: "task", title: "Watch the inbox for the venue's reply" },
    },
    { id: "reply-1", role: "assistant", content: "I'm watching the inbox." },
    {
      id: "turn-origin:handoff",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: {
        kind: "handoff",
        from: "Chief of Staff",
        task: "Find the venue's opening times for Friday",
      },
    },
    { id: "reply-2", role: "assistant", content: "Doors open at 7." },
    {
      id: "turn-origin:follow-up",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: { kind: "follow-up", reason: "Check whether Dana replied." },
    },
    {
      id: "reply-3",
      role: "assistant",
      content: "Dana replied: Friday works.",
    },
    {
      id: "turn-origin:goal",
      role: "activity",
      activityType: TURN_ORIGIN_ACTIVITY,
      content: {
        kind: "goal",
        goalId: "goal-1",
        instruction: "Keep my calendar clear on Fridays.",
        trigger: "manual/requested",
      },
    },
    { id: "reply-4", role: "assistant", content: "Friday is clear." },
  ] as Message[];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChatTranscript messages={messages} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await settleReactWork();
  const line = (kind: string) =>
    view.container.querySelector(
      `[data-slot="turn-origin"][data-kind="${kind}"]`,
    )?.textContent ?? "";
  expect(line("task")).toContain("Handed off from your conversation");
  expect(line("task")).toContain("Watch the inbox for the venue's reply");
  expect(line("handoff")).toContain(
    "Chief of Staff asked for this on your behalf",
  );
  expect(line("handoff")).toContain(
    "Find the venue's opening times for Friday",
  );
  expect(line("follow-up")).toContain("Follow-up ran.");
  expect(line("follow-up")).toContain("Check whether Dana replied.");
  expect(line("goal")).toContain("Worked on a goal. Trigger: manual");
  expect(line("goal")).toContain("Keep my calendar clear on Fridays.");
  for (const said of [
    "I'm watching the inbox.",
    "Doors open at 7.",
    "Dana replied: Friday works.",
    "Friday is clear.",
  ])
    expect(view.getByText(said)).toBeTruthy();
  expect(view.container.querySelector('[data-role="user"]')).toBeNull();
});

test("a message that only quotes the frame is the person's own", () => {
  expect(isPersonSentMessage("user", LIVE_CHECK_IN_FRAME[0])).toBe(true);
  expect(isPersonSentMessage("user", FRAMED)).toBe(false);
});

test("a live check-in starts no turn on the rail, but its plan is its own", () => {
  const items = [
    { kind: "text" as const, id: "p1", role: "user" as const, text: "Hello" },
    {
      kind: "text" as const,
      id: "a1",
      role: "assistant" as const,
      text: "Hi.",
    },
    { kind: "text" as const, id: "live", role: "user" as const, text: FRAMED },
  ];
  expect(turnsOf(items).map((turn) => turn.id)).toEqual(["p1"]);
  const plan = (id: string): VisibleChatItem => ({
    kind: "tool",
    id,
    toolCall: {
      id: `call-${id}`,
      type: "function",
      function: {
        name: UPDATE_PLAN_TOOL,
        arguments: JSON.stringify({
          steps: [{ step: "Look across the Bots", status: "in_progress" }],
        }),
      },
    },
    result: PLAN_SAVED,
  });
  const drawn = latestPlanPerTurn([
    items[0] as VisibleChatItem,
    plan("plan-a"),
    items[2] as VisibleChatItem,
    plan("plan-b"),
  ]);
  // Two jobs, two checklists: the live check-in's plan is not folded into the earlier one.
  expect(drawn.map((item) => item.id)).toEqual([
    "p1",
    "plan-a",
    "live",
    "plan-b",
  ]);
});

test("a refused live check-in is put back framed, so it is drawn as one after a reload", () => {
  const { messages, refusals } = withRefusedTurns(
    [],
    [
      {
        id: "refused-1",
        afterMessageId: null,
        initiator: "check_in",
        message: { id: "live-1", text: FRAMED },
        detail: "Your admin turned off proactivity for you.",
        createdAt: "2026-12-07T09:00:00Z",
      } as never,
    ],
  );
  expect(messages[0]?.content).toBe(FRAMED);
  expect(refusals.get("live-1")).toBe(
    "Your admin turned off proactivity for you.",
  );
});
