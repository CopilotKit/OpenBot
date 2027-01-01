import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useStartChannel } from "@/lib/channels/start";
import { queryClient } from "@/query-client";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPath,
  noContent,
  problem,
} from "./conversations-api";

// Renders the app's router and its start hook: past bun's 5 s on a loaded machine.
setDefaultTimeout(15_000);

/**
 * A FIRST MESSAGE WHOSE ANSWER WAS LOST NEVER TAKES ITS CONVERSATION AWAY, FOR ANYBODY IN IT.
 *
 * A group or a shared conversation is made to hold its first message, and one whose first message
 * fails is taken away again. But a send can reach the server and lose only its answer (a dropped
 * connection, a timeout): the server holds the message. The start then deleted the conversation, with
 * the person's message in it, and, for a shared conversation, for everyone it was shared with.
 *
 * Through the real start hook (`useStartChannel`), the real generated client and the real router,
 * with a server that keeps what it is sent at the HTTP boundary: it makes the conversation, stores
 * the first message, then loses its answer (the connection drops, or it times out with a 408). And on
 * any delete, a failed start's included, it takes the conversation away for everybody and never
 * refuses, as an OpenBot server released before 1.5 does. The app must not lose the message against
 * that server either.
 */
const NativeResponse = globalThis.Response;
const CONVERSATION = "made-for-the-first-message";

type Server = {
  /** The conversations the server holds, each with the messages stored in it. */
  conversations: Map<string, string[]>;
  /** Every delete it was asked for. */
  deletes: string[];
  /** How the first message's answer is lost, after the message was stored. */
  answer: "dropped" | "timed out";
  /** The read of the conversation's messages fails too (the connection is still down). */
  readFails: boolean;
};
const fresh = (): Server => ({
  conversations: new Map(),
  deletes: [],
  answer: "dropped",
  readFails: false,
});
let server: Server = fresh();
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === CONVERSATIONS_PATH && method === "POST") {
        server.conversations.set(CONVERSATION, []);
        return NativeResponse.json(
          {
            conversation: conversationOf({
              id: CONVERSATION,
              name: "Ada, Ben",
              agentIds: ["ada"],
              threadId: `thread-${CONVERSATION}`,
              active: true,
              lastMessageAt: null,
            }),
          },
          { status: 201 },
        );
      }
      const messages = server.conversations.get(CONVERSATION);
      if (url.pathname === conversationPath(CONVERSATION, "/messages")) {
        if (method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { id: string };
          messages?.push(body.id);
          // Stored, and the answer lost on its way back.
          if (server.answer === "timed out")
            return problem(408, "The request timed out.", "REQUEST_TIMEOUT");
          throw new TypeError("Failed to fetch");
        }
        if (server.readFails) throw new TypeError("Failed to fetch");
        if (!messages)
          return problem(404, "Not found.", "CONVERSATION_NOT_FOUND");
        return NativeResponse.json({
          messages: messages.map((id) => ({
            id,
            role: "user",
            personId: "me",
            botId: null,
            text: "Plan the offsite",
            status: "complete",
            createdAt: "2027-01-01T10:00:00.000Z",
          })),
          nextCursor: null,
        });
      }
      if (
        url.pathname === conversationPath(CONVERSATION) &&
        method === "DELETE"
      ) {
        const failedStart =
          url.searchParams.get("discardFailedStart") === "true";
        server.deletes.push(failedStart ? "failed start" : "delete");
        // As a server before 1.5 does: gone for everybody in it, whatever it holds, failed start or not.
        server.conversations.delete(CONVERSATION);
        return noContent();
      }
      // The group's other reads, as a conversation with nothing else in it answers them.
      if (url.pathname.startsWith(conversationPath(CONVERSATION)))
        return NativeResponse.json({
          members: [],
          messages: [],
          nextCursor: null,
        });
      return new NativeResponse(null, { status: 404 });
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  server = fresh();
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A screen with a box that starts a conversation as New conversation does, and the one it opens. */
function renderStart(how: "shared" | "group") {
  const failures: unknown[] = [];
  function Starting() {
    const { startShared, startGroup } = useStartChannel("new-conversation");
    const go = () =>
      (how === "shared"
        ? startShared(["ada"], ["ben@example.test"], "Plan the offsite", [])
        : startGroup(["ada", "cy"], "Plan the offsite")
      ).catch((error: unknown) => {
        failures.push(error);
      });
    return (
      <button onClick={() => void go()} type="button">
        Send
      </button>
    );
  }
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: Starting,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/group/$channelId",
      component: () => <p>Opened</p>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, failures };
}

test.each([
  ["shared", "dropped"],
  ["group", "dropped"],
  ["shared", "timed out"],
  ["group", "timed out"],
] as const)(
  "a %s conversation whose first message's answer was lost (%s) stays, with the message in it, and opens",
  async (how, answer) => {
    server.answer = answer;
    const { view, router, failures } = renderStart(how);
    const user = userEvent.setup({ document: view.container.ownerDocument });

    await user.click(await view.findByRole("button", { name: "Send" }));

    // The conversation opens on the message the server holds.
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/group/${CONVERSATION}`),
    );
    expect(failures).toEqual([]);
    // Nothing was taken away: not for the person, and not for anyone it was shared with.
    expect(server.conversations.get(CONVERSATION)?.length).toBe(1);
    expect(server.deletes).toEqual([]);
  },
);

/*
 * AND WHEN THE READ FAILS TOO, NOTHING IS TAKEN AWAY. The answer was lost and the read that would
 * settle it failed as well (the connection is still down), so whether the server holds the message is
 * unknown. A delete would take it away for everybody, so none is sent: the conversation stays, with the
 * message if it went, and the send's error goes back to the screen, whose box keeps the words.
 */
test.each(["shared", "group"] as const)(
  "a %s conversation whose first message's answer was lost and whose read failed is kept, and no delete of any kind is sent",
  async (how) => {
    server.readFails = true;
    const { view, router, failures } = renderStart(how);
    const user = userEvent.setup({ document: view.container.ownerDocument });

    await user.click(await view.findByRole("button", { name: "Send" }));

    // The send's own failure is what the screen gets, so its box keeps the words and says so.
    await waitFor(() => expect(failures).toHaveLength(1));
    expect(router.state.location.pathname).toBe("/");
    expect(server.deletes).toEqual([]);
    expect(server.conversations.get(CONVERSATION)?.length).toBe(1);
  },
);
