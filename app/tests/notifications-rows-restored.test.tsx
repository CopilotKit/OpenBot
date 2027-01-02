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
import type * as React from "react";
import { BotSectionPage } from "@/components/bot-settings/bot-pages";
import { ChecksAcrossBotsPage } from "@/components/checks-across-bots/checks-page";
import { NotificationsChecksRows } from "@/components/checks-across-bots/notifications-rows";
import { HOME_SCREEN_FIRST } from "@/components/notifications/web-push-words";
import { BrowserNotifications } from "@/components/settings/browser-notifications";
import type { AgentProfile } from "@/lib/agents/queries";
import { refreshNotificationPermission } from "@/lib/notifications/permission";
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

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

/** What this test put on the page, taken off again after each test. */
const putBack: (() => void)[] = [];
afterEach(() => {
  for (const undo of putBack.splice(0).reverse()) undo();
  refreshNotificationPermission();
});

/** Sets `name` on `target` for this test only. */
function stand(target: object, name: string, value: unknown) {
  const had = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, value });
  putBack.push(() => {
    if (had) Object.defineProperty(target, name, had);
    else delete (target as Record<string, unknown>)[name];
  });
}

/**
 * A browser with the Push API (Chromium, Firefox, Safari on a Mac), its site permission `permission`,
 * and no push subscription of OpenBot's yet.
 */
function pushBrowser(permission: NotificationPermission) {
  stand(window, "PushManager", class {});
  stand(navigator, "serviceWorker", {
    getRegistration: async () => undefined,
  });
  browser.Notification = {
    permission,
    requestPermission: async () => permission,
  };
  refreshNotificationPermission();
}

/** A browser with none of the Push API and no Notification API at all. */
function noNotificationApi() {
  for (const name of ["PushManager", "Notification"]) {
    stand(window, name, undefined);
    delete (window as unknown as Record<string, unknown>)[name];
  }
  stand(window, "isSecureContext", true);
  refreshNotificationPermission();
}

/**
 * Safari on an iPhone, in a tab, as WebKit's iPhone device profile is: no Push API and no
 * Notification API until OpenBot is added to the Home Screen.
 */
function iphoneTab() {
  noNotificationApi();
  stand(navigator, "userAgent", IPHONE);
}

/** A Bot's Notifications panel, with Settings → Notifications' row beside it to compare. */
function botPanelAndSettings() {
  return inRouter(
    <>
      <div data-testid="panel">
        <BotSectionPage
          back={() => {}}
          bot={BOT}
          open={() => {}}
          screen="reach"
        />
      </div>
      <div data-testid="settings">
        <BrowserNotifications />
      </div>
    </>,
  );
}

/** The row in `place`, once drawn: its switch (if any), its state and its words. */
async function rowIn(
  view: ReturnType<typeof inRouter>,
  place: "panel" | "settings",
) {
  const root = await view.findByTestId(place);
  const row = await waitFor(() => {
    const found = root.querySelector<HTMLElement>("[data-state]");
    if (!found) throw new Error(`no row in ${place} yet`);
    return found;
  });
  return {
    state: row.getAttribute("data-state"),
    words: row.textContent ?? "",
    toggle: within(row).queryByRole("switch", {
      name: "Notifications in this browser",
    }),
  };
}

test("blocked in the browser: a Bot's Notifications shows the same row as Settings, saying how to allow them", async () => {
  pushBrowser("denied");
  const view = botPanelAndSettings();
  const panel = await rowIn(view, "panel");
  const settings = await rowIn(view, "settings");
  expect(panel.state).toBe("blocked");
  expect(settings.state).toBe("blocked");
  expect(panel.words).toContain("Your browser blocks notifications");
  expect(panel.words).toBe(settings.words);
  // Held off, with the reason beside it: turning it on can't work until the site allows them.
  expect(panel.toggle?.hasAttribute("disabled")).toBe(true);
  expect(panel.toggle?.getAttribute("aria-checked")).toBe("false");
});

test("the browser can ask: a Bot's Notifications offers the switch that turns them on, as Settings does", async () => {
  pushBrowser("default");
  const view = botPanelAndSettings();
  const panel = await rowIn(view, "panel");
  const settings = await rowIn(view, "settings");
  expect(panel.state).toBe("off");
  expect(settings.state).toBe("off");
  expect(panel.words).toBe(settings.words);
  await waitFor(() =>
    expect(
      view
        .getByTestId("panel")
        .querySelector('[role="switch"]')
        ?.hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(panel.toggle?.getAttribute("aria-checked")).toBe("false");
});

test("on an iPhone: a Bot's Notifications says to add OpenBot to the Home Screen first, as Settings does", async () => {
  iphoneTab();
  const view = botPanelAndSettings();
  const panel = await rowIn(view, "panel");
  const settings = await rowIn(view, "settings");
  expect(panel.state).toBe("home-screen-first");
  expect(settings.state).toBe("home-screen-first");
  expect(panel.words).toContain(HOME_SCREEN_FIRST);
  expect(panel.words).toBe(settings.words);
  // No switch that would fail: what to do first, instead.
  expect(panel.toggle).toBeNull();
  expect(settings.toggle).toBeNull();
});

test("a browser that can't show them: a Bot's Notifications says so, as Settings does, rather than nothing", async () => {
  noNotificationApi();
  const view = botPanelAndSettings();
  const panel = await rowIn(view, "panel");
  const settings = await rowIn(view, "settings");
  expect(panel.state).toBe("unsupported");
  expect(settings.state).toBe("unsupported");
  expect(panel.words).toContain("This browser can't show notifications");
  expect(panel.words).toBe(settings.words);
  expect(panel.toggle).toBeNull();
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
