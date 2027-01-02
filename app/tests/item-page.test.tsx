import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { MotionGlobalConfig } from "motion/react";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { ItemPage } from "@/components/items/item-page";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { CheckInItem } from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { answerBotsList, problemResponse } from "./bots-api";
import { ORGANIZATION_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/*
 * SOMETHING A BOT FOUND, ON A PAGE OF ITS OWN (docs/proactivity.md, "Your Tasks list"). It reads as
 * the Bot's message: what it found, why it's there and where it came from, the replies the Bot
 * suggests, and a box to reply in. Opening it changes nothing; the first reply starts its
 * conversation.
 */

const originalFetch = globalThis.fetch;
const INBOX = {
  ...getGetBotResponseMock().bot,
  id: "bot_inbox",
  name: "Inbox Bot",
};
const CHIEF = {
  ...getGetBotResponseMock().bot,
  id: "bot_cos",
  name: "Chief of Staff",
};

let item: CheckInItem | undefined;
/** How the server answers Work on it with a reply: the conversation, or a refusal. */
let workOn: (() => Response) | undefined;
/** Every request the page made, as `<METHOD> <path> <body>`. */
let sent: string[] = [];

function found(given: Partial<CheckInItem> = {}): CheckInItem {
  return {
    id: "i1",
    botId: INBOX.id,
    checkInId: "c1",
    title: "Acme renews in 9 days and their last email has no reply",
    detail:
      "Dana at Acme asked on Tuesday whether the renewal can move to annual billing. Nobody has replied.",
    sourceApp: "Gmail",
    sourceRef: "gmail/search",
    sourceLink: "https://mail.google.com/mail/u/0/#inbox/abc",
    status: "open",
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    feedback: null,
    conversationId: null,
    nextSteps: [
      "Draft a reply saying yes to annual billing",
      "Ask Sam in Slack first",
      "Remind me on Monday",
    ],
    replyBotId: INBOX.id,
    foundBy: "Watching my inbox",
    ...given,
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  MotionGlobalConfig.skipAnimations = true;
  globalThis.fetch = Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, "http://localhost").pathname;
      const method = (
        input instanceof Request ? input.method : (init?.method ?? "GET")
      ).toUpperCase();
      const body =
        method === "GET"
          ? ""
          : input instanceof Request
            ? await input.clone().text()
            : String(init?.body ?? "");
      sent.push(`${method} ${path} ${body}`.trim());
      const bots = answerBotsList(
        url,
        { ...init, method },
        {
          visible: [INBOX, CHIEF],
        },
      );
      if (bots) return bots;
      if (path === `${ORGANIZATION_PATH}/check-in-items/i1` && item)
        return Response.json({ checkInItem: item });
      if (
        path === `${ORGANIZATION_PATH}/check-in-items/i1/work-on` &&
        method === "POST" &&
        workOn
      ) {
        // The answer waits a beat, as a server's does, so a second press lands while it is on its way.
        await new Promise((resolve) => setTimeout(resolve, 50));
        return workOn();
      }
      if (
        path === `${ORGANIZATION_PATH}/check-in-items/i1/feedback` &&
        method === "POST" &&
        item
      ) {
        // Not useful hides it, as Dismiss does.
        item = {
          ...item,
          status: "dismissed",
          feedback: {
            verdict: "not_useful",
            reasons: [],
            ownWords: null,
            at: new Date().toISOString(),
          },
        };
        return Response.json({ checkInItem: item });
      }
      if (
        path === `${ORGANIZATION_PATH}/check-in-items/i1/dismiss` &&
        method === "POST" &&
        item
      ) {
        item = { ...item, status: "dismissed" };
        return Response.json({ checkInItem: item });
      }
      return problemResponse(404, "not served");
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  item = undefined;
  workOn = undefined;
  sent = [];
});
afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The page at /items/i1, in a router that also has conversations, as the app's does. */
async function open() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const itemRoute = createRoute({
    getParentRoute: () => root,
    path: "/items/$itemId",
    component: function Page() {
      const { itemId } = useParams({ strict: false }) as { itemId: string };
      return <ItemPage itemId={itemId} />;
    },
  });
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => <p>conversation</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([itemRoute, channel]),
    history: createMemoryHistory({ initialEntries: ["/items/i1"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { view, router };
}

test("it reads as the Bot's message with what found it, its source and its next steps, and opening it writes nothing", async () => {
  item = found();
  const { view } = await open();
  await view.findByRole("heading", { name: item.title });
  const page = within(view.container);
  await page.findByText(/Dana at Acme asked on Tuesday/);
  expect(page.getByText(/Watching my inbox/)).toBeTruthy();
  const source = page.getByRole("link", { name: /Open in Gmail/ });
  expect(source.getAttribute("href")).toBe(item.sourceLink as string);
  expect(source.getAttribute("target")).toBe("_blank");
  for (const step of item.nextSteps ?? [])
    expect(page.getByRole("button", { name: step })).toBeTruthy();
  // The box: its editor draws only in a real browser (item-reply-browser.test.tsx reads its label).
  expect(page.getByRole("button", { name: "Send message" })).toBeTruthy();
  await act(() => settleReactWork());
  expect(sent.filter((line) => !line.startsWith("GET"))).toEqual([]);
});

test("an item from an older server, with no steps, no source and no foundBy, still reads and takes a reply", async () => {
  item = found({
    nextSteps: undefined,
    sourceLink: null,
    sourceApp: null,
    foundBy: undefined,
    replyBotId: undefined,
  });
  const { view } = await open();
  await view.findByRole("heading", { name: item.title });
  const page = within(view.container);
  await page.findByText(/Dana at Acme asked on Tuesday/);
  expect(page.queryByRole("link", { name: /Open in/ })).toBeNull();
  expect(page.queryByRole("button", { name: /Draft a reply/ })).toBeNull();
  expect(page.getByRole("button", { name: "Send message" })).toBeTruthy();
});

test("a dismissed item says so and takes no reply", async () => {
  item = found({ status: "dismissed" });
  const { view } = await open();
  await view.findByText("You dismissed this.");
  expect(
    within(view.container).queryByRole("button", { name: "Send message" }),
  ).toBeNull();
});

test("a cleared item says its Bot cleared it", async () => {
  item = found({ status: "superseded" });
  const { view } = await open();
  await view.findByText("Inbox Bot cleared this. It no longer needs you.");
  expect(
    within(view.container).queryByRole("button", { name: "Send message" }),
  ).toBeNull();
});

test("an item already started opens its conversation", async () => {
  item = found({ status: "started", conversationId: "conv_acme" });
  const { router } = await open();
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_acme"),
  );
});

test("a Chief of Staff's item from one Bot speaks as that Bot", async () => {
  item = found({
    botId: CHIEF.id,
    originBots: [{ id: INBOX.id, name: "Inbox Bot" }],
    replyBotId: INBOX.id,
    foundBy: "Chief of Staff's look",
  });
  const { view } = await open();
  const page = within(view.container);
  await page.findByText(/Dana at Acme asked on Tuesday/);
  const message = page
    .getByText(/Dana at Acme asked on Tuesday/)
    .closest("[data-slot='item-message']") as HTMLElement;
  expect(within(message).getByText("Inbox Bot")).toBeTruthy();
  expect(page.getByText(/Chief of Staff, from Inbox Bot/)).toBeTruthy();
});

test("Dismiss hides it, and the page reads as dismissed", async () => {
  item = found();
  const { view } = await open();
  const dismiss = await view.findByRole("button", { name: "Dismiss" });
  await userEvent.click(dismiss);
  await view.findByText("You dismissed this.");
  expect(sent).toContain(`POST ${ORGANIZATION_PATH}/check-in-items/i1/dismiss`);
});

/** Work on it's answer: the item started, in a conversation of its own. */
function startedIn(conversationId: string, started: boolean) {
  return () =>
    Response.json({
      checkInItem: {
        ...(item as CheckInItem),
        status: "started",
        conversationId,
      },
      task: null,
      conversation: { id: conversationId, message: "the ask", started },
    });
}

const WORK_ON = `POST ${ORGANIZATION_PATH}/check-in-items/i1/work-on`;
const workOns = () => sent.filter((line) => line.startsWith(WORK_ON));

test("pressing a step sends it as the reply and opens the conversation", async () => {
  item = found();
  workOn = startedIn("conv_acme", true);
  const { view, router } = await open();
  await userEvent.click(
    await view.findByRole("button", {
      name: "Draft a reply saying yes to annual billing",
    }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_acme"),
  );
  expect(workOns()).toEqual([
    `${WORK_ON} ${JSON.stringify({
      startInConversation: true,
      reply: "Draft a reply saying yes to annual billing",
    })}`,
  ]);
  // Started by the server: nothing is left for the conversation to send in the person's name.
  expect(takeFirstMessage("conv_acme")).toBeNull();
});

test("a reply the server refuses says why, and offers the replies again", async () => {
  item = found();
  workOn = () => problemResponse(409, "Inbox Bot has no runs left today.");
  const { view, router } = await open();
  await userEvent.click(
    await view.findByRole("button", { name: "Ask Sam in Slack first" }),
  );
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Inbox Bot has no runs left today.");
  expect(router.state.location.pathname).toBe("/items/i1");
  expect(
    view.getByRole("button", { name: "Ask Sam in Slack first" }),
  ).toBeTruthy();
});

test("a second press while the first is on its way sends once", async () => {
  item = found();
  workOn = startedIn("conv_acme", true);
  const { view, router } = await open();
  const step = await view.findByRole("button", {
    name: "Remind me on Monday",
  });
  await userEvent.click(step);
  if (step.isConnected) await userEvent.click(step);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_acme"),
  );
  expect(workOns()).toHaveLength(1);
});

test("an item already started is answered started false, and the reply is sent there as the person's message", async () => {
  item = found();
  workOn = startedIn("conv_acme", false);
  const { view, router } = await open();
  await userEvent.click(
    await view.findByRole("button", { name: "Remind me on Monday" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/conv_acme"),
  );
  expect(takeFirstMessage("conv_acme")?.text).toBe("Remind me on Monday");
});

test("Not useful hides it, and the page reads as dismissed", async () => {
  item = found();
  const { view } = await open();
  await userEvent.click(
    await view.findByRole("button", { name: "Not useful" }),
  );
  // The popover's own Not useful sends it.
  const dialog = await view.findByRole("dialog");
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Not useful" }),
  );
  await waitFor(() =>
    expect(sent).toContain(
      `POST ${ORGANIZATION_PATH}/check-in-items/i1/feedback {"verdict":"not_useful"}`,
    ),
  );
  await view.findByText("You dismissed this.");
  expect(
    within(view.container).queryByRole("button", {
      name: "Remind me on Monday",
    }),
  ).toBeNull();
});
