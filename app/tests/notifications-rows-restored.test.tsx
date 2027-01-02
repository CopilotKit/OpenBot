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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as React from "react";
import { BotSectionPage } from "@/components/bot-settings/bot-pages";
import { ChecksAcrossBotsPage } from "@/components/checks-across-bots/checks-page";
import { NotificationsChecksRows } from "@/components/checks-across-bots/notifications-rows";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import {
  ME_PATH,
  meResponse,
  PREFERENCES_PATH,
  preferencesResponse,
} from "./accounts-api";
import { notificationsResponse } from "./notifications-api";
import { pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * WHAT TODAY'S NOTIFICATIONS SETTINGS DO, IN THE NEW DESIGN. Today's Chief of Staff settings say where
 * its pings go, and today's Bot page offers to turn on browser notifications; the new design's
 * Checks across Bots and Bot settings, Notifications, had neither. And today's Proactivity switch
 * says so when the person's choice couldn't be read, where the new design's showed Off and saved On
 * over it. Each through the real screen, against a server answering as the API does.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
const browser = globalThis as { Notification?: unknown };
afterEach(() => {
  global.fetch = originalFetch;
  delete browser.Notification;
});

let preferencesRefused = false;
const writes: string[] = [];

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${path}`);
    // Checks go to Slack only, with push and Slack set up here.
    const notifications = notificationsResponse(method, path, {
      available: { push: true, slack: true, teams: false, sms: false },
      routing: { attention: ["slack"] },
    });
    if (notifications) return notifications;
    if (path === pathOf(ME_PATH))
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test", name: "Me" },
      });
    if (path === pathOf(PREFERENCES_PATH))
      return preferencesRefused
        ? Response.json(
            { status: 403, code: "PERMISSION_DENIED", title: "Forbidden" },
            { status: 403 },
          )
        : preferencesResponse({
            preferences: {
              messageListEmphasis: "thread",
              selfHostBannerDismissed: true,
              narration: null,
              skin: "openbot",
              proactive: "on",
            },
          });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  preferencesRefused = false;
  serving();
  queryClient.clear();
});

function inRouter(node: React.ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => node,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Checks across Bots says where its pings go, and opens that kind's own page", async () => {
  const view = inRouter(<ChecksAcrossBotsPage />);
  const row = await view.findByRole("link", { name: /Where pings go/ });
  // A page of its own, never back to Notifications, the page its Back button already opens.
  expect(row.getAttribute("href")).toBe("/settings/notifications/attention");
  await waitFor(() => expect(row.textContent).toContain("Slack"));
  expect(row.textContent).not.toContain("Push");
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
  avatarSeed: "g",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

/** The browser's Notification API as a page without push sees it: asks once, then answers. */
function notificationsUnasked() {
  const api = {
    permission: "default" as NotificationPermission,
    async requestPermission() {
      api.permission = "granted";
      return api.permission;
    },
  };
  browser.Notification = api;
  return api;
}

test("a Bot's Notifications offers browser notifications while they are off, and Turn on asks the browser", async () => {
  const api = notificationsUnasked();
  const view = inRouter(
    <BotSectionPage back={() => {}} bot={BOT} open={() => {}} screen="reach" />,
  );
  const turnOn = await view.findByRole("button", { name: "Turn on" });
  const row = turnOn.closest(".bot-settings-row") as HTMLElement;
  expect(within(row).getByText("Browser notifications")).toBeTruthy();

  const user = userEvent.setup({ document });
  await user.click(turnOn);
  expect(api.permission).toBe("granted");
  // On now, in every place that offers it: the row goes.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Turn on" })).toBeNull(),
  );
  // It asked the browser, and nothing of the Bot's changed on the server.
  expect(writes).toEqual([]);
});

test("a Bot's Notifications offers nothing once the browser said yes", async () => {
  const api = notificationsUnasked();
  api.permission = "granted";
  const view = inRouter(
    <BotSectionPage back={() => {}} bot={BOT} open={() => {}} screen="reach" />,
  );
  await view.findByRole("combobox");
  await settleReactWork();
  expect(view.queryByText("Browser notifications")).toBeNull();
});

test("Notifications' Proactivity says it couldn't read the person's choice, and can't be pressed over it", async () => {
  preferencesRefused = true;
  const view = inRouter(<NotificationsChecksRows />);
  const row = (await view.findByRole("switch", {
    name: "Proactivity for all your Bots",
  })) as HTMLButtonElement;
  await view.findByRole("alert", {}, { timeout: 4000 });
  await waitFor(() =>
    expect(
      row.hasAttribute("disabled") || row.hasAttribute("data-disabled"),
    ).toBe(true),
  );
  expect(writes).toEqual([]);
});
