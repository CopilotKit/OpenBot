import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { GroupChat } from "@/components/channels/group-chat";
import type { GroupMessage } from "@/lib/groups";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's question in a conversation with two Bots.
 *
 * The person asked Errand Helper which area to do first, and it asked them back. The question was
 * saved and the sidebar badge counted it, but the group conversation drew no question, so Answer on
 * the Bots page opened a conversation with nothing in it to answer and the badge could not be
 * cleared. It now waits above the composer, as it does in a conversation with one Bot, and what
 * the person sends answers it.
 *
 * The group, the inbox, the badge and the answer route are played at the HTTP boundary, the way the
 * server answers them (the server's own test holds the server to its
 * half). Everything above it is the real GroupChat and the real badge.
 */

const CHANNEL = "group-1";
const ERRANDS = "picked-harness";
const BUDGET = "budget-buddy";
const QUESTION =
  "Where are you starting, and which errands are downtown versus in Riverside?";
const WHY =
  "The best order depends on your starting point and where the errands are.";
const ANSWER =
  "From home. Dry cleaning is downtown, groceries are in Riverside.";
const REPLY = "Do downtown first, then Riverside on the way home.";

function line(
  id: string,
  agentId: string | null,
  text: string,
  status: GroupMessage["status"] = "completed",
): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId,
    text,
    status,
    createdAt: new Date().toISOString(),
  };
}

let open = true;
let refuseSends = false;
let messages: GroupMessage[] = [];
let answers: unknown[] = [];
let groupSends: unknown[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = init?.method ?? "GET";
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: ERRANDS, name: "Errand Helper", avatarSeed: "personal" },
        { id: BUDGET, name: "Budget Buddy", avatarSeed: BUDGET },
      ],
    });
    if (bots) return bots;
    // A message sent to the group is taken (202) to be answered there.
    if (
      url.pathname === conversationPath(CHANNEL, "/messages") &&
      method === "POST"
    ) {
      const sentMessage = JSON.parse(String(init?.body)) as { id: string };
      groupSends.push(sentMessage);
      // Down for now: refused as a server that is down refuses it.
      if (refuseSends) return problem(503, "The service is unavailable.");
      return Response.json(
        { id: sentMessage.id, queued: true },
        { status: 202 },
      );
    }
    // The two reads the group is drawn from: its members and its lines.
    const read = answerGroupRead(url, init, CHANNEL, {
      bots: [
        { id: ERRANDS, name: "Errand Helper" },
        { id: BUDGET, name: "Budget Buddy" },
      ],
      people: [
        { userId: "me", email: "me@example.test", name: null, creator: true },
      ],
      messages,
    });
    if (read) return read;
    {
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: open
          ? [
              {
                id: "q-1",
                botId: ERRANDS,
                conversationBotId: ERRANDS,
                // The Bot's own thread in the group, not the channel's.
                threadId: "errand-helper-group-thread",
                channelId: CHANNEL,
                question: QUESTION,
                why: WHY,
                createdAt: "2026-11-08T05:16:39.000Z",
              },
            ]
          : [],
      });
      if (approvals) return approvals;
    }
    const waiting = answerBotAttention(url, init, {
      bots: [
        attentionOf(ERRANDS, "Errand Helper", {
          questions: open ? 1 : 0,
          notify: "none",
        }),
      ],
    });
    if (waiting) return waiting;
    // As the server answers a group question: closed, the answer posted to the group, and the Bot
    // that asked queued to answer it there.
    if (
      url.pathname ===
      "/api/v2/organizations/default/people/me/questions/q-1/respond"
    ) {
      answers.push(JSON.parse(String(init?.body)));
      open = false;
      messages = [
        ...messages,
        line("person-response:q-1", null, ANSWER),
        line(`person-response:q-1:${ERRANDS}`, ERRANDS, REPLY),
      ];
      return Response.json({ id: "q-1", continueHere: false });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
  }) as typeof fetch;
});
beforeEach(() => {
  queryClient.clear();
  open = true;
  refuseSends = false;
  answers = [];
  groupSends = [];
  messages = [
    line(
      "m-1",
      null,
      "@Errand Helper which area should I do first on Saturday, downtown or Riverside? One sentence.",
    ),
    line(
      `m-1:${ERRANDS}`,
      ERRANDS,
      "Where are you starting, and which errands are in each area?",
    ),
  ];
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function conversation() {
  return render(
    <QueryClientProvider client={queryClient}>
      <BotsNavBadge />
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
}

/*
 * TRY AGAIN NEVER LEAVES ITS ID BEHIND. A message that wasn't sent keeps its first id, and Try again
 * sends it under that id, so a lost answer never makes a second copy. But Try again presses the box's
 * Send, and with a Bot's question waiting the press went as the answer to it: the id was left, and the
 * next message went under it. The server already holds a message with that id, so the next message
 * was the one that never arrived.
 */
test("a Try again that goes as an answer to a Bot's question leaves its id behind for no later message", async () => {
  open = false;
  refuseSends = true;
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });

  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    ANSWER,
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  const ended = await view.findByRole("group", { name: "How the turn ended" });
  expect(groupSends).toHaveLength(1);
  const failedId = (groupSends[0] as { id: string }).id;

  // The Bot asks while the message waits: what the box sends next answers it.
  open = true;
  refuseSends = false;
  await queryClient.invalidateQueries();
  await view.findByRole("region", {
    name: "Errand Helper is waiting on your answer",
  });
  await user.click(within(ended).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(answers).toEqual([{ response: ANSWER }]));

  // The next message is a new one, under an id of its own.
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "And the pharmacy?");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(2));
  expect((groupSends[1] as { id: string }).id).not.toBe(failedId);
});

test("a Bot's question waits in the group, and answering it there clears the badge", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });

  // The question is in the conversation it was asked in, with why it was asked.
  const card = await view.findByRole("region", {
    name: "Errand Helper is waiting on your answer",
  });
  expect(card.textContent).toContain(QUESTION);
  expect(card.textContent).toContain(WHY);
  await view.findByRole("img", { name: "1 thing needs you" });

  // The box says what is sent next answers it, and a screen reader calls it the same.
  const composer = () =>
    view.container.querySelector('form[data-slot="composer"]');
  const box = await view.findByRole("textbox", { name: "Type your answer" });
  expect(
    box
      .closest('form[data-slot="composer"]')
      ?.querySelector(
        'section[aria-label="Errand Helper is waiting on your answer"]',
      ),
  ).toBeTruthy();
  expect(composer()?.textContent).toContain("Type your answer…");
  expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();

  await user.type(box, ANSWER);
  await user.click(view.getByRole("button", { name: "Send answer" }));

  // What they sent is the answer to the question, not a new message to every Bot.
  await waitFor(() => expect(answers).toEqual([{ response: ANSWER }]));
  expect(groupSends).toEqual([]);
  // Answered: the card and the badge go, and the Bot's answer to it is in the conversation.
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: "Errand Helper is waiting on your answer",
      }),
    ).toBeNull(),
  );
  await waitFor(() =>
    expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull(),
  );
  await view.findByText(ANSWER);
  await view.findByText(REPLY);
  // And the box is a message box again, named as one (its words are the design's, not under test).
  await view.findByRole("textbox", { name: "Message" });
  expect(view.queryByRole("textbox", { name: "Type your answer" })).toBeNull();
});
