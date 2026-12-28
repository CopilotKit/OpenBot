import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AccessRequestWatch } from "@/components/plugins/access-request-watch";
import { AppRequestRoutingSection } from "@/components/settings/update-routing";
import { SidebarProvider } from "@/components/ui/sidebar";
import { type AppAccessRequest, appAccessKeys } from "@/lib/app-access/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestBody,
} from "./bot-grants-api";
import {
  NOTIFICATION_SETTINGS_PATH,
  notificationsResponse,
  type TodayReachability,
} from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Telling an admin that someone asked for access to an app: where they choose to hear it
 * (Settings, Notifications), the count on Admin's Apps, and OpenBot's own notice while it is out
 * of sight. The server sends the rest (push, email, Slack, Teams, text messages).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  queryClient.clear();
});

const CHANNELS = [
  { id: "push", title: "Push" },
  { id: "email", title: "Email" },
  { id: "slack", title: "Slack" },
];

const request = (
  overrides: Partial<AppAccessRequest> = {},
): AppAccessRequest => ({
  id: "req_1",
  appKey: "composio-gmail",
  appTitle: "Gmail",
  kind: "grant",
  status: "pending",
  note: null,
  urgent: false,
  agentId: "expenses",
  botName: "Expenses",
  requestedBy: "u_ada",
  requesterEmail: "ada@example.test",
  requesterName: "Ada",
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  resolvedAt: null,
  resolvedBy: null,
  actions: [],
  ...overrides,
});

/**
 * The API as the server answers it: the person's notification settings (a PATCH changes what the
 * next read says, as the server's does), and the waiting requests. Every request is recorded.
 */
function serving(today: TodayReachability, requests: () => AppAccessRequest[]) {
  const sent: { request: string; body: unknown }[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    sent.push({ request: `${method} ${url}`, body });
    if (url === APPS_SETTING_PATH) return appsSettingResponse(false);
    if (url.startsWith(APP_ACCESS_REQUESTS_PATH))
      return Response.json({
        appAccessRequests: requests().map(appAccessRequestBody),
        nextCursor: null,
      });
    if (method === "PATCH" && url === NOTIFICATION_SETTINGS_PATH) {
      const answer = notificationsResponse(method, url, today, body);
      today.routing = { ...today.routing, ...body.routing };
      return answer as Response;
    }
    return (
      notificationsResponse(method, url, today, body) ??
      Response.json({}, { status: 404 })
    );
  }) as unknown as typeof fetch;
  return sent;
}

/** Who is looking, and which edition of OpenBot. */
function signedIn(
  role: "owner" | "admin" | "member",
  edition: "team" | "personal" = "team",
) {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "u_admin",
    email: "admin@example.test",
    role,
    onboarding: null,
  } as never);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition,
  } as never);
}

function draw(node: ReactNode) {
  const root = createRootRoute({ component: () => node });
  const apps = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([apps]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

// Settings, Notifications

test("an admin chooses where they hear about requests for apps, from the ways OpenBot can tell them, and the choice is read back", async () => {
  signedIn("admin");
  const today: TodayReachability = { appAccessRequestChannels: CHANNELS };
  const sent = serving(today, () => []);
  const { view } = draw(<AppRequestRoutingSection />);
  expect(await view.findByText("Requests for connectors")).toBeTruthy();
  // Every way on until they choose.
  for (const channel of CHANNELS) {
    const toggle = await view.findByRole("switch", {
      name: `Someone requests a connector by ${channel.title}`,
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  }
  fireEvent.click(
    view.getByRole("switch", { name: "Someone requests a connector by Email" }),
  );
  await waitFor(() =>
    expect(sent.filter((each) => each.request.startsWith("PATCH"))).toEqual([
      {
        request: `PATCH ${NOTIFICATION_SETTINGS_PATH}`,
        body: {
          routing: { appAccessRequest: ["push", "slack", "teams", "sms"] },
        },
      },
    ]),
  );
  // What the server saved is what the switches show.
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Someone requests a connector by Email" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(
    view
      .getByRole("switch", { name: "Someone requests a connector by Push" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  // Switched back on, every way is every way again: `all`, which takes in a way set up later.
  fireEvent.click(
    view.getByRole("switch", { name: "Someone requests a connector by Email" }),
  );
  await waitFor(() =>
    expect(
      sent.filter((each) => each.request.startsWith("PATCH")).at(-1),
    ).toEqual({
      request: `PATCH ${NOTIFICATION_SETTINGS_PATH}`,
      body: { routing: { appAccessRequest: "all" } },
    }),
  );
});

test("an admin's earlier choice shows as they made it", async () => {
  signedIn("owner");
  serving(
    {
      appAccessRequestChannels: CHANNELS,
      routing: { appAccessRequest: ["email"] },
    },
    () => [],
  );
  const { view } = draw(<AppRequestRoutingSection />);
  const email = await view.findByRole("switch", {
    name: "Someone requests a connector by Email",
  });
  expect(email.getAttribute("aria-checked")).toBe("true");
  expect(
    view
      .getByRole("switch", { name: "Someone requests a connector by Push" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

test("with no way set up to tell an admin, it says requests stay in OpenBot", async () => {
  signedIn("admin");
  serving({ appAccessRequestChannels: [] }, () => []);
  const { view } = draw(<AppRequestRoutingSection />);
  expect(await view.findByText("Requests stay in OpenBot")).toBeTruthy();
  expect(view.queryAllByRole("switch")).toHaveLength(0);
});

test("a member, whom nobody asks, never sees it; nor does the one person of a personal OpenBot", async () => {
  for (const [role, edition] of [
    ["member", "team"],
    ["admin", "personal"],
  ] as const) {
    signedIn(role, edition);
    const sent = serving({ appAccessRequestChannels: CHANNELS }, () => []);
    const { view } = draw(<AppRequestRoutingSection />);
    await settleReactWork();
    expect(view.queryByText("Requests for connectors")).toBeNull();
    expect(view.queryAllByRole("switch")).toHaveLength(0);
    expect(sent).toEqual([]);
    cleanup();
    queryClient.clear();
  }
});

// The Admin sidebar's count

test("Admin's Apps shows how many requests are waiting, and says so to a screen reader", async () => {
  signedIn("admin");
  serving({}, () => [
    request(),
    request({ id: "req_2" }),
    request({ id: "req_3", appKey: "notion", appTitle: "Notion" }),
  ]);
  const { view } = draw(
    <SidebarProvider>
      <AdminSidebar />
    </SidebarProvider>,
  );
  // The count's words are in the link, so a screen reader reads them with its name.
  const apps = await waitFor(() => {
    const link = view.getByRole("link", { name: /^Connectors/ });
    expect(link.textContent).toBe("Connectors, 3 requests waiting");
    return link;
  });
  expect(apps.getAttribute("href")).toBe("/admin/plugins");
  const badge = apps.parentElement?.querySelector(
    "[data-sidebar=menu-badge]",
  ) as HTMLElement;
  expect(badge.textContent).toBe("3");
  expect(badge.getAttribute("aria-hidden")).toBe("true");
});

test("with nothing waiting, Admin's Apps has no count", async () => {
  signedIn("admin");
  serving({}, () => []);
  const { view } = draw(
    <SidebarProvider>
      <AdminSidebar />
    </SidebarProvider>,
  );
  const apps = await view.findByRole("link", { name: /^Connectors/ });
  await settleReactWork();
  expect(apps.textContent).toBe("Connectors");
  expect(view.container.querySelector("[data-sidebar=menu-badge]")).toBeNull();
});

// OpenBot's own notice

type Shown = { title: string; body?: string; tag?: string };

/** Notifications allowed, and OpenBot open but out of sight; every notice raised is recorded. */
function outOfSight(): { shown: Shown[]; restore: () => void } {
  const shown: Shown[] = [];
  const original = globalThis.Notification;
  const hasFocus = document.hasFocus;
  class Recorded {
    static permission = "granted";
    onclick: (() => void) | null = null;
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, body: options?.body, tag: options?.tag });
    }
    close() {}
  }
  globalThis.Notification = Recorded as unknown as typeof Notification;
  document.hasFocus = () => false;
  return {
    shown,
    restore: () => {
      globalThis.Notification = original;
      document.hasFocus = hasFocus;
    },
  };
}

/** The watcher's next read of the waiting requests, as its timer would make it. */
async function readAgain() {
  await queryClient.refetchQueries({ queryKey: appAccessKeys.inbox() });
  await settleReactWork();
}

test("a new request while OpenBot is out of sight raises one notice, never for what was waiting nor for the admin's own", async () => {
  const notices = outOfSight();
  try {
    signedIn("admin");
    let waiting = [request()];
    const sent = serving({ appAccessRequestChannels: CHANNELS }, () => waiting);
    draw(<AccessRequestWatch />);
    await waitFor(() =>
      expect(
        sent.some((each) =>
          each.request.startsWith(`GET ${APP_ACCESS_REQUESTS_PATH}`),
        ),
      ).toBe(true),
    );
    await settleReactWork();
    // What was waiting when OpenBot opened is not news.
    expect(notices.shown).toEqual([]);
    waiting = [
      request(),
      request({
        id: "req_2",
        appKey: "notion",
        appTitle: "Notion",
        urgent: true,
        note: "For the launch plan",
      }),
      // Filed by the admin themselves.
      request({ id: "req_3", requestedBy: "u_admin", requesterName: "Me" }),
    ];
    await readAgain();
    await waitFor(() => expect(notices.shown).toHaveLength(1));
    expect(notices.shown[0]).toEqual({
      title: "Urgent: Ada asked for Notion",
      body: "Give Notion to Expenses. “For the launch plan”",
      tag: "openbot-request-req_2",
    });
    // Read again with nothing new: nothing more.
    await readAgain();
    expect(notices.shown).toHaveLength(1);
  } finally {
    notices.restore();
  }
});

/*
 * Found on a real stack: a waiting request that moved to a different step (the app added, so
 * turning it on for a Bot became giving it to the Bot, under the same id) was told again by email
 * and web push, and the open tab said nothing. Asking again with a new note is the same step.
 */
test("a waiting request that moves to a different step is announced once more; a new note alone is not", async () => {
  const notices = outOfSight();
  try {
    signedIn("admin");
    let waiting = [request({ id: "req_5", kind: "enable" })];
    const sent = serving({ appAccessRequestChannels: CHANNELS }, () => waiting);
    draw(<AccessRequestWatch />);
    await waitFor(() =>
      expect(
        sent.some((each) =>
          each.request.startsWith(`GET ${APP_ACCESS_REQUESTS_PATH}`),
        ),
      ).toBe(true),
    );
    await settleReactWork();
    expect(notices.shown).toEqual([]);
    // Asked again with a note and urgent: the same step, nothing to say.
    waiting = [
      request({ id: "req_5", kind: "enable", note: "Today", urgent: true }),
    ];
    await readAgain();
    expect(notices.shown).toEqual([]);
    // The app was added: the same request now asks to give it to the Bot.
    waiting = [
      request({ id: "req_5", kind: "grant", note: "Today", urgent: true }),
    ];
    await readAgain();
    await waitFor(() => expect(notices.shown).toHaveLength(1));
    expect(notices.shown[0]).toEqual({
      title: "Urgent: Ada asked for Gmail",
      body: "Give Gmail to Expenses. “Today”",
      tag: "openbot-request-req_5",
    });
    // The same actions in another order are the same step.
    waiting = [
      request({
        id: "req_5",
        kind: "grant",
        actions: ["composio-gmail/B", "composio-gmail/A"],
      }),
    ];
    await readAgain();
    await waitFor(() => expect(notices.shown).toHaveLength(2));
    waiting = [
      request({
        id: "req_5",
        kind: "grant",
        actions: ["composio-gmail/A", "composio-gmail/B"],
      }),
    ];
    await readAgain();
    expect(notices.shown).toHaveLength(2);
  } finally {
    notices.restore();
  }
});

test("an admin who turned push off for requests gets no notice from OpenBot", async () => {
  const notices = outOfSight();
  try {
    signedIn("admin");
    let waiting: AppAccessRequest[] = [];
    const sent = serving(
      {
        appAccessRequestChannels: CHANNELS,
        routing: { appAccessRequest: ["email"] },
      },
      () => waiting,
    );
    draw(<AccessRequestWatch />);
    await waitFor(() =>
      expect(
        sent.some((each) =>
          each.request.startsWith(`GET ${APP_ACCESS_REQUESTS_PATH}`),
        ),
      ).toBe(true),
    );
    await settleReactWork();
    waiting = [request({ id: "req_2" })];
    await readAgain();
    // The settings were asked, and said no push.
    await waitFor(() =>
      expect(
        sent.some(
          (each) => each.request === `GET ${NOTIFICATION_SETTINGS_PATH}`,
        ),
      ).toBe(true),
    );
    await settleReactWork();
    expect(notices.shown).toEqual([]);
  } finally {
    notices.restore();
  }
});

test("a notice opens the request on Admin, Apps", async () => {
  const notices = outOfSight();
  const opened: Notification[] = [];
  const Recorded = globalThis.Notification;
  globalThis.Notification = class extends (Recorded as unknown as {
    new (title: string, options?: NotificationOptions): Notification;
  }) {
    constructor(title: string, options?: NotificationOptions) {
      super(title, options);
      opened.push(this);
    }
  } as unknown as typeof Notification;
  try {
    signedIn("admin");
    let waiting: AppAccessRequest[] = [];
    const sent = serving({ appAccessRequestChannels: CHANNELS }, () => waiting);
    const { router } = draw(<AccessRequestWatch />);
    await waitFor(() =>
      expect(
        sent.some((each) =>
          each.request.startsWith(`GET ${APP_ACCESS_REQUESTS_PATH}`),
        ),
      ).toBe(true),
    );
    await settleReactWork();
    waiting = [request({ id: "req_9" })];
    await readAgain();
    await waitFor(() => expect(opened).toHaveLength(1));
    opened[0]?.onclick?.(new Event("click"));
    await waitFor(() =>
      expect(router.state.location.href).toBe("/admin/plugins?request=req_9"),
    );
  } finally {
    globalThis.Notification = Recorded;
    notices.restore();
  }
});
