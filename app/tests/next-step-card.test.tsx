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
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { SuggestionRow } from "@/components/suggestions/suggestion-row";
import {
  kindOf,
  NextStepCard,
  refusedSuggestion,
  suggestedItemOf,
} from "@/lib/copilot/next-step-tool";
import { queryClient } from "@/query-client";
import { answerBotsList, sentRequest } from "./bots-api";
import { CHECK_IN_ITEMS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/*
 * The card a Bot's `suggest_next_step` draws where it raised something, such as a Chief of Staff's
 * first look across the person's Bots. It shows the item as it is now, read by its id, so a reload
 * shows what became of it; Work on it and Hide are the Needs you row's own. And wherever an item a
 * Bot raised from what other Bots found is listed, it says which Bots it came from.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const DETAIL =
  "Decision: Rosa asked for the signed renewal by Friday. Sales and Support both saw it.";

function item(status: string) {
  return {
    id: "item_1",
    botId: "cos",
    checkInId: "chk_cos",
    title: "Send Acme the signed renewal",
    detail: DETAIL,
    sourceApp: "Gmail",
    sourceRef: null,
    sourceLink: "https://mail.google.com/mail/u/0/#inbox/abc",
    status,
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    createdAt: "2026-12-07T09:00:00Z",
    originBots: [
      { id: "sales", name: "Sales" },
      { id: "support", name: "Support" },
    ],
  };
}

/** The server: the item as it stands, and Work on it and Hide as the API answers them. */
function serving(status: string, { starts = true } = {}) {
  const writes: ReturnType<typeof sentRequest>[] = [];
  let current = item(status);
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = pathOf(input);
    if (sent.method !== "GET") writes.push(sent);
    const bots = answerBotsList(input, init, {
      visible: [
        { id: "sales", name: "Sales", avatarSeed: "sales-seed" },
        { id: "support", name: "Support", avatarSeed: "support-seed" },
      ],
    });
    if (bots) return bots;
    if (path === `${CHECK_IN_ITEMS_PATH}/item_1`)
      return Response.json({ checkInItem: current });
    if (path === `${CHECK_IN_ITEMS_PATH}/item_1/work-on`) {
      current = { ...current, status: "started" };
      return Response.json({
        checkInItem: current,
        task: null,
        conversation: {
          id: "conv_cos",
          message: "Send Acme the signed renewal",
          // A server from before this answers without `started`: the app sends the message.
          ...(starts &&
          (sent.body as { startInConversation?: boolean } | undefined)
            ?.startInConversation === true
            ? { started: true }
            : {}),
        },
      });
    }
    if (path === `${CHECK_IN_ITEMS_PATH}/item_1/dismiss`) {
      current = { ...current, status: "dismissed" };
      return Response.json({ checkInItem: current });
    }
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
  return writes;
}

/** `children` drawn in a conversation, `/channel/ch_1`, as the transcript draws a tool's card. */
function inConversation(children: ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => <>{children}</>,
  });
  const router = createRouter({
    routeTree: root.addChildren([channel]),
    history: createMemoryHistory({ initialEntries: ["/channel/ch_1"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** As a server-side tool's answer reaches the transcript: a JSON string, encoded again. */
const SUGGESTED = JSON.stringify(JSON.stringify({ suggested: "item_1" }));

const card = (result: unknown, running = false) => (
  <NextStepCard
    detail={DETAIL}
    result={result}
    running={running}
    sourceLink="https://mail.google.com/mail/u/0/#inbox/abc"
    title="Send Acme the signed renewal"
    toolCallId="call_1"
  />
);

test("reads the item's id however the answer was encoded, and a refusal as one", () => {
  expect(suggestedItemOf(SUGGESTED)).toBe("item_1");
  expect(suggestedItemOf({ suggested: "item_1" })).toBe("item_1");
  expect(suggestedItemOf("Refused. Too many suggestions.")).toBeUndefined();
  expect(refusedSuggestion(JSON.stringify("Refused. Too many."))).toBe(true);
  expect(refusedSuggestion(SUGGESTED)).toBe(false);
});

test("the kind is read from the start of the detail, in any of the ways a model writes it", () => {
  expect(kindOf("Decision: pick a vendor.")).toEqual({
    kind: "Decision",
    rest: "pick a vendor.",
  });
  expect(kindOf("**Action** — reply to Rosa.").kind).toBe("Action");
  expect(kindOf("For information. The deploy went out.").kind).toBe(
    "For information",
  );
  expect(kindOf("Rosa asked for the renewal.")).toEqual({
    kind: null,
    rest: "Rosa asked for the renewal.",
  });
});

test("while the Bot raises it, the card shows the call's own words and nothing to press", () => {
  serving("open");
  const { view } = inConversation(card(undefined, true));
  return waitFor(() => {
    expect(view.getByText("Send Acme the signed renewal")).toBeTruthy();
    expect(view.getByText("Decision")).toBeTruthy();
    expect(
      view.getByText(
        "Rosa asked for the signed renewal by Friday. Sales and Support both saw it.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: "Work on it" })).toBeNull();
  });
});

test("raised, it shows where it came from and Work on it, which opens the work as the Needs you row does", async () => {
  const writes = serving("open");
  const { view, router } = inConversation(card(SUGGESTED));
  const work = await view.findByRole("button", { name: "Work on it" });
  expect(view.getByRole("button", { name: "Hide" })).toBeTruthy();
  expect(view.getByText("From Sales, Support")).toBeTruthy();
  expect(view.getByText("Gmail")).toBeTruthy();
  expect(view.getByText("Open mail.google.com")).toBeTruthy();
  fireEvent.click(work);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "POST",
    path: `${CHECK_IN_ITEMS_PATH}/item_1/work-on`,
  });
  expect(writes[0]?.key).toBeTruthy();
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_cos"),
  );
  /*
   * NOTHING IN THE PERSON'S NAME (David, 2026-12-08): the server starts the Bot on it there, and the
   * conversation it opens has no message waiting to go as theirs.
   */
  expect(writes[0]?.body).toEqual({ startInConversation: true });
  expect(takeFirstMessage("conv_cos")).toBeNull();
});

test("against a server from before, Work on it still sends the item as the conversation's first message", async () => {
  serving("open", { starts: false });
  const { view, router } = inConversation(card(SUGGESTED));
  fireEvent.click(await view.findByRole("button", { name: "Work on it" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_cos"),
  );
  expect(takeFirstMessage("conv_cos")).toMatchObject({
    text: "Send Acme the signed renewal",
  });
});

test("Hide hides it, and the card says so in place of its buttons", async () => {
  const writes = serving("open");
  const { view } = inConversation(card(SUGGESTED));
  fireEvent.click(await view.findByRole("button", { name: "Hide" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.path).toBe(`${CHECK_IN_ITEMS_PATH}/item_1/dismiss`);
  expect(
    await view.findByText("Hidden. It won't be raised again for 30 days."),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Work on it" })).toBeNull();
});

test("opened again, it shows what became of the item, not the call", async () => {
  serving("started");
  const started = inConversation(card(SUGGESTED));
  expect(
    await started.view.findByText("Started. Any change asks you first."),
  ).toBeTruthy();
  expect(started.view.queryByRole("button", { name: "Work on it" })).toBeNull();
  cleanup();
  queryClient.clear();
  serving("superseded");
  const cleared = inConversation(card(SUGGESTED));
  expect(
    await cleared.view.findByText("Cleared. This no longer needs you."),
  ).toBeTruthy();
});

/*
 * EACH ITEM ITS OWN CONVERSATION (found in dogfooding, 18 Dec 2026, on OpenBot Mobile: a person
 * pressed one of their Chief of Staff's items and landed on another's work, because every item went
 * to the one conversation with that Bot). A started item names the conversation made for it, and
 * Open goes there and nowhere else; a server from before names none, and there is nothing to open.
 */
test("started in a conversation of its own, Open goes back to that conversation", async () => {
  serving("started");
  global.fetch = ((original) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (pathOf(input) === `${CHECK_IN_ITEMS_PATH}/item_1`)
        return Response.json({
          checkInItem: { ...item("started"), conversationId: "conv_item_1" },
        });
      return original(input, init);
    }) as typeof fetch)(global.fetch);
  const { view, router } = inConversation(card(SUGGESTED));
  // The app's link drawn as a button (Button with `render`): role button, and the address it opens.
  const open = await view.findByRole("button", {
    name: "Open: Send Acme the signed renewal",
  });
  expect(open.getAttribute("href")).toBe("/channel/conv_item_1");
  fireEvent.click(open);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_item_1"),
  );
});

test("started against a server from before, which names no conversation, there is nothing to open", async () => {
  serving("started");
  const { view } = inConversation(card(SUGGESTED));
  await view.findByRole("status");
  expect(view.queryByRole("button", { name: /^Open:/ })).toBeNull();
});

test("a refused call draws nothing", async () => {
  serving("open");
  const { view } = inConversation(
    card(JSON.stringify("Refused. You've raised enough for now.")),
  );
  await settleReactWork();
  expect(
    view.container.querySelector('[data-slot="next-step-card"]'),
  ).toBeNull();
});

test("a Needs you row says which Bots an item came from", async () => {
  serving("open");
  const { view } = inConversation(
    <SuggestionRow botName="Chief of Staff" suggestion={item("open")} />,
  );
  expect(await view.findByText("From Sales, Support")).toBeTruthy();
  // Each Bot's avatar beside the names, which say them once to a screen reader.
  const avatars = view.container.querySelectorAll(
    '[data-slot="origin-bots"] [aria-hidden] [role="img"][aria-label]',
  );
  expect(
    new Set([...avatars].map((one) => one.getAttribute("aria-label"))),
  ).toEqual(new Set(["Sales", "Support"]));
});

test("a row an item raised from its own reading names no other Bot", async () => {
  serving("open");
  const own = { ...item("open"), originBots: undefined };
  const { view } = inConversation(
    <SuggestionRow botName="Sales" suggestion={own} />,
  );
  expect(await view.findByText("Send Acme the signed renewal")).toBeTruthy();
  expect(view.queryByText(/^From /)).toBeNull();
});
