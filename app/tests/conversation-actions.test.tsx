import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ConversationActions } from "@/components/channels/conversation-actions";
import type { ChannelSummary } from "@/lib/channels/queries";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { answerBotsList } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  conversationPath,
  noContent,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Pin and Delete in the Bot panel beside an open conversation. Whether it is pinned is read from
 * the sidebar's list, and leaving the conversation is the caller's, so these tests serve the list
 * and assert on the requests and on when `leave` ran.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function summary(
  id: string,
  pinned: boolean,
  named: string | null = null,
  more: Partial<ChannelSummary> = { canRename: true },
): ChannelSummary {
  return {
    ...more,
    id,
    name: "Expenses",
    agentIds: ["expenses"],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    summary: named,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    pinned,
    lastReadAt: null,
  };
}

const requests: string[] = [];
/** What each change to a conversation asked for, in order. */
const changes: unknown[] = [];
/** The person's Bots, as the Bot search lists them. */
const BOTS = [
  { id: "expenses", name: "Expenses", avatarSeed: "expenses" },
  { id: "sales", name: "Sales Bot", avatarSeed: "sales" },
  { id: "research", name: "Research Desk", avatarSeed: "research" },
];
function serving(
  channels: ChannelSummary[],
  edition: "team" | "personal" = "team",
  /** Whether the server can carry a conversation on with another Bot (`conversationBotChange`). */
  conversationBotChange = true,
) {
  requests.length = 0;
  changes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (String(input) === DEPLOYMENT_PATH)
      return Response.json({ edition, conversationBotChange });
    const bots = answerBotsList(input, init, { visible: BOTS });
    if (bots) return bots;
    requests.push(`${method} ${String(input)}`);
    const path = String(input).split("?")[0];
    if (method === "GET" && path === CONVERSATIONS_PATH)
      return Response.json(conversationPage(channels));
    // A change answers with what it changed; a delete with nothing.
    if (method === "PATCH" && path === conversationPath("c1")) {
      const change = JSON.parse(String(init?.body)) as {
        pinned?: boolean;
        botId?: string;
      };
      changes.push(change);
      if (change.botId)
        return Response.json({
          botIds: [change.botId],
          name: BOTS.find((bot) => bot.id === change.botId)?.name ?? "",
          threadId: "thread-c1-moved",
        });
      return Response.json({ pinned: change.pinned });
    }
    if (method === "DELETE" && path === conversationPath("c1"))
      return noContent();
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

function draw(
  leave: () => Promise<unknown> = async () => {},
  botIds: readonly string[] = ["expenses"],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ConversationActions botIds={botIds} channelId="c1" leave={leave} />
    </QueryClientProvider>,
  );
}

test("a conversation that is not pinned offers Pin, and pinning asks for it", async () => {
  serving([summary("c1", false)]);
  const view = draw();

  const pin = await view.findByRole("button", { name: "Pin conversation" });
  await waitFor(() => expect(pin.hasAttribute("disabled")).toBe(false));
  fireEvent.click(pin);

  await waitFor(() =>
    expect(requests).toContain(
      "PATCH /api/v2/organizations/default/conversations/c1",
    ),
  );
  expect(changes).toEqual([{ pinned: true }]);
  // Nothing went to the address pinning used to have.
  expect(
    requests.filter((request) => request.includes("/api/channels")),
  ).toEqual([]);
});

test("a pinned conversation offers Unpin", async () => {
  serving([summary("c1", true)]);
  const view = draw();

  expect(
    await view.findByRole("button", { name: "Unpin conversation" }),
  ).toBeTruthy();
});

test("Delete is confirmed, and leaves the conversation before deleting it", async () => {
  serving([summary("c1", false)]);
  const order: string[] = [];
  const view = draw(async () => {
    order.push(`leave after ${requests.length} requests`);
  });

  fireEvent.click(
    await view.findByRole("button", { name: "Delete conversation…" }),
  );
  expect(requests).not.toContain(
    "DELETE /api/v2/organizations/default/conversations/c1",
  );

  fireEvent.click(await view.findByRole("button", { name: "Delete" }));

  await waitFor(() =>
    expect(requests).toContain(
      "DELETE /api/v2/organizations/default/conversations/c1",
    ),
  );
  expect(
    requests.filter((request) => request.includes("/api/channels")),
  ).toEqual([]);
  expect(order).toEqual(["leave after 1 requests"]);
});

test("a main chat is never offered Delete, whichever read says it is one", async () => {
  const offered = async (channel: ChannelSummary, main?: boolean) => {
    serving([channel]);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ConversationActions
          botIds={["expenses"]}
          channelId="c1"
          leave={async () => {}}
          main={main}
        />
      </QueryClientProvider>,
    );
    const pin = await view.findByRole("button", { name: "Pin conversation" });
    await waitFor(() => expect(pin.hasAttribute("disabled")).toBe(false));
    await settleReactWork();
    const shown =
      view.queryByRole("button", { name: "Delete conversation…" }) !== null;
    cleanup();
    return shown;
  };

  // Any other conversation is offered it.
  expect(await offered(summary("c1", false))).toBe(true);
  // The conversation's own read says it is the main chat.
  expect(await offered(summary("c1", false), true)).toBe(false);
  // Its row in the list says so.
  expect(
    await offered(summary("c1", false, null, { canRename: true, main: true })),
  ).toBe(false);
  expect(requests.some((request) => request.startsWith("DELETE"))).toBe(false);
});

test("Delete asks about the conversation by its name, not its Bot's", async () => {
  // The channel's `name` is its Bot's ("Expenses"); the conversation is called by its summary.
  serving([summary("c1", false, "Kingfisher Back Colour")]);
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Delete conversation…" }),
  );

  expect(
    await view.findByRole("dialog", {
      name: "Delete “Kingfisher Back Colour”?",
    }),
  ).toBeTruthy();
  expect(view.queryByRole("dialog", { name: "Delete Expenses?" })).toBeNull();
});

test("a conversation with no name yet is asked about as this conversation", async () => {
  serving([summary("c1", false)]);
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Delete conversation…" }),
  );

  expect(
    await view.findByRole("dialog", { name: "Delete this conversation?" }),
  ).toBeTruthy();
});

test("in the personal edition, Delete does not speak of everyone in the conversation", async () => {
  // One person uses the personal edition, so nobody else is in a conversation to lose it.
  serving([summary("c1", false, "Kingfisher Back Colour")], "personal");
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Delete conversation…" }),
  );

  const dialog = await view.findByRole("dialog", {
    name: "Delete “Kingfisher Back Colour”?",
  });
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "This deletes the conversation and all its messages. The Bot stays. You can't undo this.",
    ),
  );
  expect(dialog.textContent).not.toContain("everyone");
});

test("in the team edition, Delete says others in the conversation keep it", async () => {
  serving([summary("c1", false, "Kingfisher Back Colour")], "team");
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Delete conversation…" }),
  );

  const dialog = await view.findByRole("dialog", {
    name: "Delete “Kingfisher Back Colour”?",
  });
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "This deletes the conversation and all its messages. If other people are in it, only you leave, and they keep it. The Bot stays. You can't undo this.",
    ),
  );
  expect(dialog.textContent).not.toContain("for everyone");
});

/*
 * MOVE TO…: the conversation and everything said in it, moved to another Bot the person picks, as
 * ChatGPT's Move to project and Claude's Move chat move a chat into another project. Picking a Bot
 * moves it at once, through updateConversation's botId, as the person.
 */

test("Move to… moves the conversation to the Bot the person picks, at once", async () => {
  serving([summary("c1", false, "Quarterly forecast")]);
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", {
      name: "Move conversation to another Bot…",
    }),
  );
  const dialog = await view.findByRole("dialog", { name: "Move conversation" });
  expect(dialog.textContent).toContain(
    "The Bot you choose gets everything said so far.",
  );
  // The Bot it has now is listed, and can't be picked.
  const current = await view.findByRole("option", {
    name: "Expenses, current",
  });
  expect(current.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(current);
  expect(changes).toEqual([]);

  fireEvent.click(await view.findByRole("option", { name: "Sales Bot" }));
  await waitFor(() => expect(changes).toEqual([{ botId: "sales" }]));
  // Done, the dialog closes.
  await waitFor(() =>
    expect(
      view.queryByRole("dialog", { name: "Move conversation" }),
    ).toBeNull(),
  );
});

test("Move to… says why it didn't move when the server refuses", async () => {
  serving([summary("c1", false)]);
  const refusing = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH")
      return problem(
        409,
        "A Bot is still working in this conversation. Change its Bot once it's done.",
      );
    return refusing(input, init);
  }) as typeof fetch;
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", {
      name: "Move conversation to another Bot…",
    }),
  );
  fireEvent.click(await view.findByRole("option", { name: "Research Desk" }));
  expect(
    (await view.findByRole("alert")).textContent?.includes(
      "A Bot is still working in this conversation.",
    ),
  ).toBe(true);
  // Still open, so the person can try again.
  expect(view.getByRole("dialog", { name: "Move conversation" })).toBeTruthy();
});

test("while its Bot is working, Move to… says it moves once that's done, and sends nothing", async () => {
  serving([summary("c1", false, null, { canRename: true, busy: true })]);
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", {
      name: "Move conversation to another Bot…",
    }),
  );
  const dialog = await view.findByRole("dialog", { name: "Move conversation" });
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "is still working here. Move the conversation once it's done, or stop it first.",
    ),
  );
  expect(view.queryByRole("combobox", { name: "Search your Bots" })).toBeNull();
  expect(changes).toEqual([]);
});

test("Move to… is offered only where the leaders offer moving a chat", async () => {
  const offered = async (
    channel: ChannelSummary,
    botIds: readonly string[] = ["expenses"],
    conversationBotChange = true,
  ) => {
    serving([channel], "team", conversationBotChange);
    const view = draw(async () => {}, botIds);
    // Pin shows once the list is read; Move to… is decided from the same read.
    const pin = await view.findByRole("button", { name: "Pin conversation" });
    await waitFor(() => expect(pin.hasAttribute("disabled")).toBe(false));
    await settleReactWork();
    const shown =
      view.queryByRole("button", {
        name: "Move conversation to another Bot…",
      }) !== null;
    cleanup();
    return shown;
  };

  // The person who started a conversation with one Bot.
  expect(await offered(summary("c1", false))).toBe(true);
  // Somebody else in it: only the owner of a chat moves it.
  expect(await offered(summary("c1", false, null, { canRename: false }))).toBe(
    false,
  );
  // A group conversation keeps the Bots it was started with.
  expect(
    await offered(
      { ...summary("c1", false), agentIds: ["expenses", "sales"] },
      ["expenses", "sales"],
    ),
  ).toBe(false);
  // A task's own conversation stays with the Bot doing the task.
  expect(
    await offered(summary("c1", false, null, { canRename: true, task: true })),
  ).toBe(false);
  // A server that can't carry a conversation to another Bot.
  expect(await offered(summary("c1", false), ["expenses"], false)).toBe(false);
});
