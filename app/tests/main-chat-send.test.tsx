import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isCancelledError, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useMainChatSend } from "@/components/main-chat/use-main-chat-send";
import { groupKeys, groupQueryOptions } from "@/lib/groups";
import { sendScope } from "@/lib/main-chat/send-scope";
import { deferred } from "@/lib/older-browsers";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  answerGroupRead,
  conversationPath,
  delayedBody,
  noContent,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A TAG IN A MAIN CHAT IS A HAND-OFF; A TAG IN A SUBTHREAD ADDS THE BOT.
 *
 * What the line above the box said Send would do is what Send does: in a Bot's main chat a message
 * that tags another Bot is still the main chat's, left to the screen's own send, and its Bot works
 * with the tagged one; New Subthread, asked for on purpose, starts a subthread with the tagged Bots
 * and goes there; in a subthread it adds the Bot not there yet, then goes to it. An untagged message
 * is left to the screen's own send.
 *
 * Everything below `fetch` is real: the start sequence, the generated client, the router. The server
 * here records each write, and answers a subthread as the API does: the main chat's Bot and those
 * named.
 */
const NativeResponse = globalThis.Response;
const MAIN = "main-ledger";
const SUBTHREAD = "sub-new";
/** A Bot the server refuses to add. */
const STRANGER = "stranger";

let writes: { method: string; path: string; body: unknown }[] = [];
const reads: string[] = [];
let intercept:
  | ((url: URL, init?: RequestInit) => Promise<Response> | undefined)
  | undefined;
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
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") writes.push({ method, path: url.pathname, body });
      else reads.push(url.pathname);
      const held = intercept?.(url, init);
      if (held) return held;
      if (url.pathname === conversationPath(MAIN, "/subthreads"))
        return NativeResponse.json(
          {
            conversation: {
              id: SUBTHREAD,
              name: "New subthread",
              botIds: ["ledger", ...((body?.botIds as string[]) ?? [])],
              threadId: "thread-new",
              active: true,
              lastMessageAt: null,
              originConversationId: MAIN,
              driver: "person",
              tookOver: false,
              run: 0,
            },
          },
          { status: 201 },
        );
      if (url.pathname.endsWith("/messages") && method === "POST")
        return NativeResponse.json(
          { id: (body as { id: string }).id, queued: true },
          { status: 202 },
        );
      // A Bot the person can't bring in is refused, as the API refuses it.
      if (
        url.pathname.endsWith("/bots") &&
        method === "POST" &&
        (body as { botId?: string }).botId === STRANGER
      )
        return problem(404, "Couldn't find that conversation.");
      if (url.pathname.endsWith("/bots") && method === "POST")
        return noContent();
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  send = undefined;
  intercept = undefined;
  reads.length = 0;
  writes = [];
  queryClient.clear();
  setCurrentOrganization("default");
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

let send: ReturnType<typeof useMainChatSend> | undefined;

function Sender() {
  send = useMainChatSend();
  return <Outlet />;
}

function drawAt(path: string) {
  const root = createRootRoute({ component: Sender });
  const at = (to: string) =>
    createRoute({
      path: to,
      getParentRoute: () => root,
      component: () => null,
    });
  const router = createRouter({
    routeTree: root.addChildren([
      at("/channel/$channelId"),
      at("/group/$channelId"),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

async function sender() {
  await waitFor(() => expect(send).toBeDefined());
  if (!send) throw new Error("no send");
  return send;
}

/*
 * FOUND IN THE END-TO-END RUN: "Work with @Knowledge to check ..." in General Assistant's main chat
 * started a group with Knowledge and took the person there; only Knowledge answered, the main chat
 * heard nothing, and the group was named with the raw message. The message is the main chat's Bot's,
 * which hands the work to Knowledge and reports back there.
 */
test("in a main chat, a message tagging another Bot is the main chat's own, sent by the screen: no subthread, nowhere else", async () => {
  const router = drawAt(`/channel/${MAIN}`);
  const scope = sendScope({ kind: "main", lead: "ledger" }, ["scout"]);
  expect(scope?.action).toBe("hand-off");
  const handled = await (await sender())({
    scope,
    conversationId: MAIN,
    members: ["ledger"],
    text: "Work with @Scout to find three venues",
  });
  expect(handled).toBe(false);
  expect(writes).toEqual([]);
  await settleReactWork();
  expect(router.state.location.pathname).toBe(`/channel/${MAIN}`);
});

test("New Subthread, on purpose, with a Bot tagged starts a subthread with it and opens there", async () => {
  const router = drawAt(`/channel/${MAIN}`);
  const scope = { action: "new-subthread" as const, botIds: ["scout"] };
  const handled = await (await sender())({
    scope,
    conversationId: MAIN,
    members: ["ledger"],
    text: "@Scout find three venues",
  });
  expect(handled).toBe(true);
  expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    `POST ${conversationPath(MAIN, "/subthreads")}`,
    `POST ${conversationPath(SUBTHREAD, "/messages")}`,
  ]);
  expect(writes[0]?.body).toEqual({ botIds: ["scout"] });
  // The tagged Bot answers; the message never went to the main chat.
  expect(writes[1]?.body).toMatchObject({
    text: "@Scout find three venues",
    botId: "scout",
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/group/${SUBTHREAD}`),
  );
});

test("in a subthread, a message tagging a Bot not there adds it, then goes to it", async () => {
  const router = drawAt(`/group/${SUBTHREAD}`);
  const scope = sendScope(
    { kind: "subthread", lead: "ledger", partners: ["scout"] },
    ["scout", "atlas"],
  );
  const handled = await (await sender())({
    scope,
    conversationId: SUBTHREAD,
    members: ["ledger", "scout"],
    text: "@Atlas @Scout compare them",
  });
  expect(handled).toBe(true);
  expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    `POST ${conversationPath(SUBTHREAD, "/bots")}`,
    `POST ${conversationPath(SUBTHREAD, "/messages")}`,
  ]);
  expect(writes[0]?.body).toEqual({ botId: "atlas" });
  // Two Bots named: both answer, in turn.
  expect(writes[1]?.body).toMatchObject({ botId: null });
  expect(router.state.location.pathname).toBe(`/group/${SUBTHREAD}`);
});

/*
 * The design's acceptance check for inviting a Bot to a subthread: a refused addition never sends the
 * message. The send fails out loud (the screen keeps the words, with Try again), and the person stays.
 */
test("in a subthread, a Bot that can't be added fails the send: the message never goes", async () => {
  const router = drawAt(`/channel/${SUBTHREAD}`);
  const scope = sendScope({ kind: "subthread", lead: "ledger", partners: [] }, [
    STRANGER,
  ]);
  expect(scope?.action).toBe("add");
  await expect(
    (await sender())({
      scope,
      conversationId: SUBTHREAD,
      members: ["ledger"],
      text: "@Stranger look at this",
    }),
  ).rejects.toThrow();
  expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    `POST ${conversationPath(SUBTHREAD, "/bots")}`,
  ]);
  await settleReactWork();
  expect(router.state.location.pathname).toBe(`/channel/${SUBTHREAD}`);
});

test("a message that tags nobody is left to the screen's own send", async () => {
  drawAt(`/channel/${MAIN}`);
  const handled = await (await sender())({
    scope: sendScope({ kind: "main", lead: "ledger" }, []),
    conversationId: MAIN,
    members: ["ledger"],
    text: "Hello",
  });
  expect(handled).toBe(false);
  expect(writes).toEqual([]);
});

const adding = {
  scope: sendScope({ kind: "subthread", lead: "ledger", partners: ["scout"] }, [
    "atlas",
    "doc",
  ]),
  conversationId: SUBTHREAD,
  members: ["ledger", "scout"],
  text: "@Atlas @Doc compare them",
  messageId: "compare",
};

function cancelled(error: unknown) {
  if (!isCancelledError(error)) throw error;
}

test.each(["another organization", "straight back"])(
  "leaving while adding the first Bot stops the next add and the message (%s)",
  async (where) => {
    const router = drawAt(`/channel/${SUBTHREAD}`);
    const started = deferred<AbortSignal | null | undefined>();
    const release = deferred<void>();
    intercept = (url, init) => {
      if (!url.pathname.endsWith("/bots")) return;
      started.resolve(init?.signal);
      return release.promise.then(noContent);
    };
    const sending = (await sender())(adding).catch(cancelled);
    const signal = await started.promise;
    setCurrentOrganization("elsewhere");
    if (where === "straight back") setCurrentOrganization("default");
    release.resolve();
    await sending;
    expect(writes.map(({ path }) => path)).toEqual([
      conversationPath(SUBTHREAD, "/bots"),
    ]);
    expect(reads).toEqual([]);
    expect(router.state.location.pathname).toBe(`/channel/${SUBTHREAD}`);
    expect(signal?.aborted).toBe(true);
  },
);

function confirmed(url: URL, init?: RequestInit) {
  return answerGroupRead(url, init, SUBTHREAD, {
    bots: [{ id: "ledger", name: "Ledger" }],
    people: [],
    messages: [
      {
        id: adding.messageId,
        ownerUserId: "me",
        agentId: null,
        text: adding.text,
        status: "completed",
        createdAt: "2026-12-31T12:34:56Z",
      },
    ],
  });
}

test.each(["accepted", "refused"])(
  "a late %s message cannot change a fresh visit's confirmed line or open the old chat",
  async (answer) => {
    const router = drawAt(`/channel/${SUBTHREAD}`);
    const delayed = delayedBody();
    intercept = (url, init) => {
      if (init?.method === "POST" && url.pathname.endsWith("/messages"))
        return delayed.hold(
          answer === "accepted"
            ? NativeResponse.json(
                { id: adding.messageId, queued: true },
                { status: 202 },
              )
            : problem(503, "Try later."),
          init.signal,
        );
      const read = confirmed(url, init);
      if (read) return Promise.resolve(read);
    };
    const sending = (await sender())(adding).catch(cancelled);
    const signal = await delayed.reading;
    setCurrentOrganization("elsewhere");
    setCurrentOrganization("default");
    const fresh = await queryClient.fetchQuery(groupQueryOptions(SUBTHREAD));
    expect(fresh.messages[0]?.id).toBe(adding.messageId);
    intercept = undefined;
    reads.length = 0;
    delayed.finish();
    await sending;
    const key = groupKeys.detail(SUBTHREAD);
    expect(reads).toEqual([]);
    expect(queryClient.getQueryData<typeof fresh>(key)).toEqual(fresh);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    expect(router.state.location.pathname).toBe(`/channel/${SUBTHREAD}`);
    expect(signal?.aborted).toBe(true);
  },
);

test("rollback keeps a line already confirmed and the check for a lost answer stops on leaving", async () => {
  const router = drawAt(`/channel/${SUBTHREAD}`);
  const reply = delayedBody();
  const receipt = delayedBody();
  let checking = false;
  intercept = (url, init) => {
    if (init?.method === "POST" && url.pathname.endsWith("/messages"))
      return reply.hold(problem(503, "Could not finish."), init.signal);
    const read = confirmed(url, init);
    if (!read) return;
    return checking && url.pathname.endsWith("/messages")
      ? receipt.hold(read, init?.signal)
      : Promise.resolve(read);
  };
  const sending = (await sender())(adding);
  await reply.reading;
  const fresh = await queryClient.fetchQuery(groupQueryOptions(SUBTHREAD));
  expect(fresh.messages[0]?.id).toBe(adding.messageId);
  checking = true;
  reply.finish();
  const signal = await receipt.reading;
  const now = queryClient.getQueryData<typeof fresh>(
    groupKeys.detail(SUBTHREAD),
  );
  setCurrentOrganization("elsewhere");
  setCurrentOrganization("default");
  reads.length = 0;
  receipt.finish();
  expect(await sending).toBe(true);
  expect(now).toEqual(fresh);
  expect(reads).toEqual([]);
  expect(signal?.aborted).toBe(true);
  expect(router.state.location.pathname).toBe(`/channel/${SUBTHREAD}`);
});

test("leaving while the sent subthread loads keeps the destination the person chose", async () => {
  const router = drawAt(`/channel/${SUBTHREAD}`);
  const delayed = delayedBody();
  intercept = (url, init) => {
    const response = confirmed(url, init);
    if (!response) return;
    return url.pathname.endsWith("/members")
      ? delayed.hold(response, init?.signal)
      : Promise.resolve(response);
  };
  const sending = (await sender())(adding);
  await delayed.reading;
  await act(() =>
    router.navigate({ to: "/channel/$channelId", params: { channelId: MAIN } }),
  );
  delayed.finish();
  expect(await sending).toBe(true);
  expect(writes.map(({ path }) => path)).toEqual(
    ["/bots", "/bots", "/messages"].map((rest) =>
      conversationPath(SUBTHREAD, rest),
    ),
  );
  expect(router.state.location.pathname).toBe(`/channel/${MAIN}`);
});

test("a retry here adds only the missing Bot and reuses the message id after a refusal", async () => {
  const router = drawAt(`/channel/${SUBTHREAD}`);
  const submit = await sender();
  let denied = false;
  intercept = (url, init) => {
    if (
      !denied &&
      url.pathname.endsWith("/bots") &&
      JSON.parse(String(init?.body)).botId === "doc"
    ) {
      denied = true;
      return Promise.resolve(problem(503, "Try later."));
    }
    if (url.pathname.endsWith("/messages") && init?.method === "POST")
      return Promise.resolve(problem(503, "Try later."));
  };
  await expect(submit(adding)).rejects.toThrow("Try later.");
  await expect(submit(adding)).rejects.toThrow("Try later.");
  intercept = undefined;
  await act(async () => {
    expect(await submit(adding)).toBe(true);
  });
  const message = { id: adding.messageId, text: adding.text, botId: null };
  expect(writes.map(({ body }) => body)).toEqual([
    { botId: "atlas" },
    { botId: "doc" },
    { botId: "doc" },
    message,
    message,
  ]);
  expect(router.state.location.pathname).toBe(`/group/${SUBTHREAD}`);
});
