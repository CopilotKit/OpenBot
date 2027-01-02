import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import {
  HeldForRequestError,
  heldForRun,
  heldForSent,
} from "@/lib/requests/held-for";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A "YES" THE SERVER HELD FOR A REQUEST BRINGS THAT REQUEST FORWARD, KEEPS THE WORDS, AND IS HEARD
 * (the design's R50).
 *
 * Found on staging: with a question open, a typed "yes" went out as a message and closed the
 * question unanswered; with an approval open, "yes" went to the Bot as a message. The server now
 * holds a message that only agrees and names the request (REQUEST_WAITING through the chat runtime,
 * `heldFor` through the API). Here: the answer as each transport brings it to the page is read as
 * held, and nothing else is; and the dock, given the held request, brings it forward, a question as
 * much as an approval, says so in its polite live region every time, the same words or not, and
 * answers nothing. The words stay in the box.
 *
 * Everything below `fetch` is real: the dock, its hooks, the generated client, the query cache.
 */
const NativeResponse = globalThis.Response;
const BOT = "ledger";
const HERE = "conv-here";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

type Served = Record<string, unknown> & { id: string };
let served: Served[] = [];
/** Every write the requests API was sent: none, when a held message answers nothing. */
let writes: string[] = [];
let originalFetch: typeof fetch;

let raised = 0;
function request(over: Partial<Served> & { id: string }): Served {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: over.kind ?? "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

/** The problem the chat runtime's gate answers a held run with, as the server writes it. */
const HELD_PROBLEM = {
  type: "https://open.bot/errors/request-waiting",
  title: "A request waits on you here.",
  status: 422,
  detail:
    "Your Bot is waiting on you. Answer on its card. Your message wasn't sent.",
  code: "REQUEST_WAITING",
  category: "conflict",
  retryable: false,
  requestId: "req_http_1",
  heldFor: { requestId: "drafts", kind: "question" },
  error:
    "Your Bot is waiting on you. Answer on its card. Your message wasn't sent.",
};

test("a held run is read as held whichever way the runtime reports it, and nothing else is", () => {
  // Through Intelligence: the client's own words, the body after them.
  expect(
    heldForRun(
      new Error(`REST run request failed: ${JSON.stringify(HELD_PROBLEM)}`),
    ),
  ).toEqual({ requestId: "drafts", kind: "question" });
  // Over the plain event stream: AG-UI's HTTP agent keeps the parsed body as `payload`.
  expect(
    heldForRun(
      Object.assign(new Error(`HTTP 422: ${JSON.stringify(HELD_PROBLEM)}`), {
        status: 422,
        payload: HELD_PROBLEM,
      }),
    ),
  ).toEqual({ requestId: "drafts", kind: "question" });
  // The HTTP request's own id is never taken for the request held for.
  expect(
    heldForRun(
      new Error(
        `REST run request failed: ${JSON.stringify({ ...HELD_PROBLEM, heldFor: undefined })}`,
      ),
    ),
  ).toBeNull();
  // A busy conversation, a plan refusal, a network failure: not held.
  for (const other of [
    new Error("Thread already running"),
    new Error(
      'REST run request failed: {"code":"PLAN_REQUIRED","status":402,"requestId":"req_2"}',
    ),
    new Error("Failed to fetch"),
    null,
  ])
    expect(heldForRun(other)).toBeNull();
  // Through the API: `heldFor` beside `queued: false`; a message that went has none.
  expect(
    heldForSent({
      queued: false,
      heldFor: { requestId: "invite", kind: "approval" },
    } as never),
  ).toEqual({ requestId: "invite", kind: "approval" });
  expect(heldForSent({ queued: true, id: "m1" } as never)).toBeNull();
});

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
      if (url.pathname === REQUESTS && method === "GET")
        return NativeResponse.json({
          requests: served,
          counts: { open: served.length, later: 0 },
          nextCursor: null,
        });
      if (url.pathname.startsWith(REQUESTS) && method !== "GET")
        writes.push(`${method} ${url.pathname}`);
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  writes = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/**
 * A conversation's screen as far as a held message goes: the dock, and a message box whose send the
 * server held, as channel-chat.tsx and group-chat.tsx handle it (the words stay, the dock is told).
 */
function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const dock = useRequestDock({
    conversationId: channelId,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  const [box, setBox] = useState("");
  const send = async () => {
    const words = box;
    setBox("");
    try {
      // The server held it: the chat runtime refused the run with REQUEST_WAITING.
      const held = heldForRun(
        new Error(`REST run request failed: ${JSON.stringify(HELD_PROBLEM)}`),
      );
      if (held) throw new HeldForRequestError(held);
    } catch (error) {
      if (!(error instanceof HeldForRequestError)) throw error;
      dock.messageSent(error.held.requestId);
      setBox(words);
    }
  };
  return (
    <div>
      {dock.dock}
      <textarea
        aria-label="Message"
        onChange={(event) => setBox(event.target.value)}
        value={box}
      />
      <button onClick={() => void send()} type="button">
        Send
      </button>
    </div>
  );
}

function draw() {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: Conversation,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const liveRegion = () =>
  document.querySelector<HTMLElement>('[role="status"][aria-atomic="true"]');

test("a question the server held a yes for comes forward over an approval, is heard every time, and nothing is answered", async () => {
  // The approval is newer, so it is the one shown; the yes was held for the question.
  served = [
    request({ id: "drafts", subject: "Include drafts?" }),
    request({
      id: "invite",
      kind: "approval",
      subject: "Send the invite to Sam",
      allowedDecisions: ["allow_once", "deny"],
    }),
  ];
  const view = draw();
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await waitFor(() =>
    expect(within(dock).getByRole("heading", { level: 3 }).textContent).toBe(
      "Send the invite to Sam",
    ),
  );
  const user = userEvent.setup({ document });
  const box = view.getByRole("textbox", { name: "Message" });
  await user.type(box, "yes");
  await user.click(view.getByRole("button", { name: "Send" }));

  // The question comes forward, selected and open.
  await waitFor(() =>
    expect(within(dock).getByRole("heading", { level: 3 }).textContent).toBe(
      "Include drafts?",
    ),
  );
  // A screen reader hears it, politely, in the dock's one live region.
  await waitFor(() =>
    expect(liveRegion()?.textContent?.trim().length ?? 0).toBeGreaterThan(0),
  );
  const first = liveRegion()?.textContent;
  // The words stay in the box, and nothing was answered.
  expect((box as HTMLTextAreaElement).value).toBe("yes");
  expect(writes).toEqual([]);

  // The same yes again: the region empties and fills again, so it is heard again.
  const heard: string[] = [];
  const region = liveRegion();
  if (!region) throw new Error("no live region");
  const watching = new MutationObserver(() =>
    heard.push(region.textContent ?? ""),
  );
  watching.observe(region, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  await user.click(view.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(heard.at(-1)).toBe(first ?? ""));
  watching.disconnect();
  expect(heard).toContain("");
  expect((box as HTMLTextAreaElement).value).toBe("yes");
  expect(writes).toEqual([]);
  await act(async () => undefined);
});
