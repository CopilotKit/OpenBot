import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { midTurnMessageId } from "@openbot/shared/mid-turn-message";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { forgetQueuedMessages } from "@/components/channels/composer/queue-store";
import { ConversationView } from "@/components/channels/conversation-view";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { conversationPath, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/**
 * A MESSAGE TYPED WHILE THE BOT WORKS REACHES IT AT ITS NEXT STEP, NOT AT THE END OF THE TURN.
 *
 * Reported in dogfooding: on a long run, a message typed mid-turn sat Queued and unread for over ten
 * minutes, because what is queued only went once the turn ended. Now, where the server takes one, a
 * queued message of words is handed to the server for the Bot's next step (sendMidTurnMessage). The
 * Bot's run streams it into the conversation as the person's message, `mid-turn-<id>`, and it leaves
 * the Queued row for the transcript. A turn that ends before another step leaves it unread: it is
 * taken back (withdrawMidTurnMessage) and goes as the next turn, as before.
 *
 * The real conversation view, composer and transcript. `fetch` answers as the server does; the
 * server's own half is proved in the backend's mid-turn-message tests.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let handPending: Promise<void> | undefined;
/** What the server answers a take-back: whether a step of the Bot's read the message. */
let withdrawAnswer: "read" | "returned" = "returned";

const CONVERSATION = "conversation-1";
const HAND = conversationPath(CONVERSATION, "/mid-turn-messages");

function json(status: number, body: unknown): Response {
  return new NativeResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ body, method, path: url.pathname });
    if (method === "POST" && url.pathname === HAND) {
      if (handPending) await handPending;
      const { id } = body as { id: string };
      return json(202, { message: { id, state: "waiting" } });
    }
    const withdraw = url.pathname.match(
      /\/mid-turn-messages\/([^/]+)\/withdraw$/,
    );
    if (method === "POST" && withdraw) {
      return json(200, {
        message: {
          id: decodeURIComponent(withdraw[1] ?? ""),
          state: withdrawAnswer,
        },
      });
    }
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  calls = [];
  handPending = undefined;
  withdrawAnswer = "returned";
  sessionStorage.clear();
  // A fresh conversation each time: what a step read is drawn until the conversation holds it.
  forgetQueuedMessages();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const STEER = "Skip crate 3, it's empty.";

function props(
  busy: boolean,
  messages: readonly Message[],
  onSubmit: (draft: ComposerDraft) => Promise<void>,
) {
  return {
    channelId: CONVERSATION,
    messages,
    midTurnMessages: true,
    onStop: () => {},
    onSubmit,
    pending: busy,
    queueKey: `conversation:${CONVERSATION}`,
    queueWhileBusy: true,
    stoppable: busy,
  };
}

async function queue(
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
  text: string,
) {
  await user.type(view.getByRole("textbox", { name: "Message" }), text);
  await user.click(view.getByRole("button", { name: "Queue message" }));
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: `Remove queued message: ${text}` }),
    ).toBeDefined(),
  );
}

/** The id the queue gave the message, read off what it handed the server. */
async function handedId(): Promise<string> {
  await waitFor(() =>
    expect(calls.some((call) => call.path === HAND)).toBe(true),
  );
  const hand = calls.find((call) => call.path === HAND);
  return (hand?.body as { id?: string } | undefined)?.id ?? "";
}

const WORK: Message[] = [
  { content: "Weigh every crate.", id: "u1", role: "user" },
  { content: "Crate 1 weighs 12 kg.", id: "a1", role: "assistant" },
];

test("taking a message back waits for its hand but never withdraws it in a different organization", async () => {
  const hand = Promise.withResolvers<void>();
  handPending = hand.promise;
  const view = render(
    <ConversationView {...props(true, WORK, async () => {})} />,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  try {
    await queue(view, user, STEER);
    await handedId();
    await user.click(
      view.getByRole("button", { name: `Remove queued message: ${STEER}` }),
    );
    view.unmount();
    setCurrentOrganization("west");
    hand.resolve();
    await settleReactWork();
    expect(calls.filter((call) => call.path.endsWith("/withdraw"))).toEqual([]);
  } finally {
    hand.resolve();
    setCurrentOrganization("default");
  }
});

test("a message typed mid-turn is handed to the Bot, and leaves the queue for the transcript once it reads it", async () => {
  const sent: string[] = [];
  const onSubmit = async (draft: ComposerDraft) => {
    sent.push(draft.text);
  };
  const view = render(<ConversationView {...props(true, WORK, onSubmit)} />);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await queue(view, user, STEER);

  // Handed to the server for the Bot's next step, words and all, while the turn goes on.
  const id = await handedId();
  expect(calls.find((call) => call.path === HAND)?.body).toEqual({
    id,
    text: STEER,
  });
  expect(sent).toEqual([]);

  // The Bot's next step reads it: its run streams it in as the person's message.
  const read: Message[] = [
    ...WORK,
    { content: STEER, id: midTurnMessageId(id), role: "user" },
  ];
  view.rerender(<ConversationView {...props(true, read, onSubmit)} />);
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: `Remove queued message: ${STEER}` }),
    ).toBeNull(),
  );
  expect(view.getByText(STEER)).toBeDefined();

  // The turn ends: nothing goes again, the Bot already has it.
  view.rerender(<ConversationView {...props(false, read, onSubmit)} />);
  await settleReactWork();
  expect(sent).toEqual([]);
});

test("a message the turn ended without reading is taken back and goes as the next turn", async () => {
  const sent: string[] = [];
  const onSubmit = async (draft: ComposerDraft) => {
    sent.push(draft.text);
  };
  const view = render(<ConversationView {...props(true, WORK, onSubmit)} />);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await queue(view, user, STEER);
  const id = await handedId();

  withdrawAnswer = "returned";
  view.rerender(<ConversationView {...props(false, WORK, onSubmit)} />);
  await waitFor(() => expect(sent).toEqual([STEER]));
  expect(
    calls.some(
      (call) =>
        call.path ===
        conversationPath(CONVERSATION, `/mid-turn-messages/${id}/withdraw`),
    ),
  ).toBe(true);
});

test("a message read just as the turn ended is not sent again", async () => {
  const sent: string[] = [];
  const onSubmit = async (draft: ComposerDraft) => {
    sent.push(draft.text);
  };
  const view = render(<ConversationView {...props(true, WORK, onSubmit)} />);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await queue(view, user, STEER);
  await handedId();

  // The server says a step read it, though this tab never saw it streamed in.
  withdrawAnswer = "read";
  view.rerender(<ConversationView {...props(false, WORK, onSubmit)} />);
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: `Remove queued message: ${STEER}` }),
    ).toBeNull(),
  );
  await settleReactWork();
  expect(sent).toEqual([]);
  // The conversation has it: it is drawn as sent, never gone from the screen (`keepReadByTheBot`).
  expect(view.getByText(STEER)).toBeDefined();
});

test("Remove takes a handed message back from the Bot", async () => {
  const onSubmit = async () => {};
  const view = render(<ConversationView {...props(true, WORK, onSubmit)} />);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await queue(view, user, STEER);
  const id = await handedId();

  await user.click(
    view.getByRole("button", { name: `Remove queued message: ${STEER}` }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: `Remove queued message: ${STEER}` }),
    ).toBeNull(),
  );
  expect(
    calls.some(
      (call) =>
        call.path ===
        conversationPath(CONVERSATION, `/mid-turn-messages/${id}/withdraw`),
    ),
  ).toBe(true);
});

test("without the server's say-so, a message typed mid-turn waits for the turn to end as before", async () => {
  const sent: string[] = [];
  const onSubmit = async (draft: ComposerDraft) => {
    sent.push(draft.text);
  };
  const view = render(
    <ConversationView
      {...props(true, WORK, onSubmit)}
      midTurnMessages={false}
    />,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await queue(view, user, STEER);
  await settleReactWork();
  expect(calls.some((call) => call.path === HAND)).toBe(false);
  view.rerender(
    <ConversationView
      {...props(false, WORK, onSubmit)}
      midTurnMessages={false}
    />,
  );
  await waitFor(() => expect(sent).toEqual([STEER]));
});
