import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ConversationActions } from "@/components/channels/conversation-actions";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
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
): ChannelSummary {
  return {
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
function serving(
  channels: ChannelSummary[],
  edition: "team" | "personal" = "team",
) {
  requests.length = 0;
  changes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (String(input) === DEPLOYMENT_PATH) return Response.json({ edition });
    requests.push(`${method} ${String(input)}`);
    const path = String(input).split("?")[0];
    if (method === "GET" && path === CONVERSATIONS_PATH)
      return Response.json(conversationPage(channels));
    // A change answers with what it changed; a delete with nothing.
    if (method === "PATCH" && path === conversationPath("c1")) {
      const change = JSON.parse(String(init?.body)) as { pinned?: boolean };
      changes.push(change);
      return Response.json({ pinned: change.pinned });
    }
    if (method === "DELETE" && path === conversationPath("c1"))
      return noContent();
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

function draw(leave: () => Promise<unknown> = async () => {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Signed in, as the app is wherever this panel shows: the icon above Pin is kept for the person.
  client.setQueryData(currentUserQueryOptions().queryKey, {
    id: "user-1",
  } as never);
  return render(
    <QueryClientProvider client={client}>
      <ConversationActions
        botIds={["knowledge"]}
        channelId="c1"
        leave={leave}
      />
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

test("in the team edition, Delete says it goes for everyone in the conversation", async () => {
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
      "This deletes the conversation and all its messages for everyone in it. The Bot stays. You can't undo this.",
    ),
  );
});
