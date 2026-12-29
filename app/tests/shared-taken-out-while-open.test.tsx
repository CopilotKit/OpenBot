import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { HereNow } from "@/components/channels/here-now";
import { CONVERSATION_PRESENCE_MS } from "@/components/channels/use-conversation-presence";
import { useSayTyping } from "@/components/channels/use-typing";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Taken out of a shared conversation while it is open (the shared conversations end-to-end run, 16
 * Dec 2026): the person who started it took Ines out, and Ines's page went on showing the
 * conversation. Nothing she had open read it again, and what it did ask in the background (saying
 * she had it open, every 20 seconds) was refused as not found and dropped. Like Slack and Teams, the
 * page says at once that she no longer has access.
 */
const CHANNEL = "shared-taken-out";
const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Reyes",
  creator: true,
};
const INES = {
  userId: "ines",
  email: "ines@example.test",
  name: "Ines Duarte",
  creator: false,
};
const group: GroupFixture = {
  bots: [{ id: "courier", name: "Courier" }],
  people: [MORGAN, INES],
  messages: [
    {
      id: "m1",
      ownerUserId: MORGAN.userId,
      agentId: null,
      text: "Morning, both.",
      status: "completed",
      createdAt: "2026-12-16T09:00:00Z",
    },
  ],
};
let takenOut = false;
/** The heartbeat, held so the test says when the next one goes. */
const heartbeats: (() => void)[] = [];
let originalFetch: typeof fetch;
let originalSetInterval: typeof window.setInterval;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  originalSetInterval = window.setInterval;
  window.setInterval = ((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (delay === CONVERSATION_PRESENCE_MS && typeof handler === "function") {
      heartbeats.push(handler as () => void);
      return 0;
    }
    return originalSetInterval(handler, delay, ...args);
  }) as typeof window.setInterval;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: INES.userId, role: "user", email: INES.email },
      });
    if (url.pathname.endsWith("/settings/artifact-collaboration"))
      return Response.json({ presence: true, appsInPages: true });
    // Out of it, everything about the conversation is not found for her, as the server answers.
    if (takenOut && url.pathname.startsWith(conversationPath(CHANNEL)))
      return problem(
        404,
        "Couldn't find that conversation.",
        "CONVERSATION_NOT_FOUND",
      );
    if (url.pathname === conversationPath(CHANNEL, "/presence"))
      return method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            people: [
              { personId: INES.userId, name: INES.name, since: "2026-12-16" },
            ],
            nextCursor: null,
          });
    if (url.pathname === conversationPath(CHANNEL, "/typing"))
      return new Response(null, { status: 204 });
    if (url.pathname === conversationPath(CHANNEL) && method === "GET")
      return Response.json({
        id: CHANNEL,
        kind: "group",
        shared: true,
        title: null,
      });
    const read = answerGroupRead(input, init, CHANNEL, group);
    if (read) return read;
    const bots = answerBotsList(url, init, {
      visible: [{ id: "courier", name: "Courier", avatarSeed: "courier" }],
    });
    if (bots) return bots;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
});
afterAll(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  window.setInterval = originalSetInterval;
  GlobalRegistrator.unregister();
});

/** Ines's box, which says she is typing as her words change. */
let sayTyping: () => void = () => {};
function TypingBox() {
  sayTyping = useSayTyping(CHANNEL);
  return null;
}

function openAsInes() {
  heartbeats.length = 0;
  takenOut = false;
  queryClient.clear();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    // As the group route draws it: who is here in its header, the conversation under it.
    routeTree: createRootRoute({
      component: () => (
        <>
          <HereNow channelId={CHANNEL} enabled />
          <GroupChat channelId={CHANNEL} shared />
          <TypingBox />
        </>
      ),
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const accessLost = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-slot=access-lost]");

test("taken out while it is open, the next heartbeat says she no longer has access", async () => {
  const view = openAsInes();
  await view.findByText("Morning, both.");
  await waitFor(() => expect(heartbeats.length).toBeGreaterThan(0));
  expect(accessLost(view)).toBeNull();

  takenOut = true;
  await act(async () => {
    for (const beat of heartbeats) beat();
  });

  await waitFor(() => expect(accessLost(view)).toBeTruthy(), {
    timeout: 3000,
  });
  expect(accessLost(view)?.getAttribute("role")).toBe("status");
  // What was read before is not kept on screen.
  expect(view.queryByText("Morning, both.")).toBeNull();
  cleanup();
});

test("taken out while it is open, saying she is typing says she no longer has access too", async () => {
  const view = openAsInes();
  await view.findByText("Morning, both.");

  takenOut = true;
  await act(async () => {
    sayTyping();
  });

  await waitFor(() => expect(accessLost(view)).toBeTruthy(), {
    timeout: 3000,
  });
  expect(view.queryByText("Morning, both.")).toBeNull();
  cleanup();
});
