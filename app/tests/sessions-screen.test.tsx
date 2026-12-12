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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { SessionsPage } from "@/components/settings/sessions";
import { settingsSidebarItems } from "@/components/settings/settings-sidebar";
import type { Session } from "@/lib/api/generated/model";
import {
  getListSessionsMockHandler,
  getListSessionsResponseMock,
  getSessionsMock,
} from "@/lib/api/generated/sessions/sessions.msw";
import { ListSessionsResponse } from "@/lib/api/generated/sessions/sessions.zod";
import { sessionDevice } from "@/lib/sessions/device";
import { SESSIONS_PATH } from "@/lib/sessions/paths";
import { queryClient as appQueryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Settings → Where you're signed in, against the spec's own server.
 *
 * The MSW handlers are the ones Orval generates beside the client, at the API's addresses with the
 * spec's examples. The generated DELETE answers 204 to anything, which the real API does not: a
 * session that has ended is its 404 `SESSION_NOT_FOUND`. So the fake here keeps the sessions and
 * answers as the API does (`signedIn`). A request anywhere else is not found, so a hand-written
 * address cannot pass.
 */

const requests: string[] = [];
const server = setupServer(
  ...getSessionsMock(),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}${url.search}`);
});

const SESSIONS = "/api/v2/organizations/default/people/me/sessions";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  requests.length = 0;
  appQueryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw() {
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: SESSIONS_PATH,
        component: SessionsPage,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [SESSIONS_PATH] }),
  });
  return render(
    <QueryClientProvider client={appQueryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** A problem answer, as the API writes one. */
function problem(status: number, code: string, detail: string) {
  return HttpResponse.json(
    {
      type: "https://open.bot/errors/example",
      title: detail,
      status,
      detail,
      code,
      category: "permission",
      retryable: false,
      requestId: "req_example",
      traceId: "trace_example",
    },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

const CHROME_ON_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Signed in in three places, the spec's two (this Mac, a phone) and Chrome on a Windows PC, kept as
 * the API keeps them: newest sign-in first, a DELETE ends one, and ending one that has already
 * ended is its 404 `SESSION_NOT_FOUND`, in the spec's own words. Answers what was ended, in order.
 */
function signedIn(extra: Session[] = []) {
  const [here, phone] = getListSessionsResponseMock().sessions;
  const pc: Session = {
    id: "s1b8e0c4f9a2d7635",
    createdAt: "2026-11-12T10:00:00.000Z",
    lastActiveAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    expiresAt: "2026-11-19T10:00:00.000Z",
    ipAddress: null,
    userAgent: CHROME_ON_WINDOWS,
    current: false,
  };
  // The API's order, which puts the phone ahead of this Mac only if it signed in later: here it is
  // listed first on purpose, so the screen's "this device first" is what is under test.
  let sessions: Session[] = [phone, here, pc, ...extra];
  const ended: { id: string; key: string }[] = [];
  server.use(
    getListSessionsMockHandler(() =>
      // The fake answers as the spec says it may: checked against the generated schema.
      ListSessionsResponse.parse({ sessions, nextCursor: null }),
    ),
    http.delete(`*${SESSIONS}/:sessionId`, ({ params, request }) => {
      const id = String(params.sessionId);
      if (!sessions.some((session) => session.id === id))
        return problem(
          404,
          "SESSION_NOT_FOUND",
          "Couldn't find that session. It may have ended already.",
        );
      ended.push({ id, key: request.headers.get("idempotency-key") ?? "" });
      sessions = sessions.filter((session) => session.id !== id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return {
    ended,
    /** Ends one somewhere else, as another tab or the session running out does. */
    endElsewhere: (id: string) => {
      sessions = sessions.filter((session) => session.id !== id);
    },
    here,
    phone,
    pc,
  };
}

/** Each row of the list, in order. */
const rows = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll('[data-slot="item"]');

test("lists every place the person is signed in, this device first and marked, with Sign out on each other one only", async () => {
  const { here, phone, pc } = signedIn();
  const view = draw();

  await view.findByRole("button", { name: "Sign out OpenBot Mobile on iOS" });
  const listed = rows(view);
  expect(listed).toHaveLength(3);
  // This device first, marked, and with nothing to press: its sign-out is the app's own.
  expect(within(listed[0] as HTMLElement).queryByRole("button")).toBeNull();
  expect(listed[0]?.textContent).toContain("This device");
  expect(listed[0]?.textContent).toContain(here.ipAddress as string);
  // Each other one names the browser and system, says when it was last active, and has its own Sign out.
  expect(listed[1]?.textContent).toContain(phone.ipAddress as string);
  expect(listed[1]?.textContent).not.toContain("This device");
  expect(listed[2]?.textContent).not.toContain("This device");
  expect(
    view.getByRole("button", { name: "Sign out Chrome on Windows" }),
  ).toBeTruthy();
  // The row's button is described by its second line, so two of the same browser can be told apart.
  const button = view.getByRole("button", {
    name: "Sign out Chrome on Windows",
  });
  const described = document.getElementById(
    button.getAttribute("aria-describedby") ?? "",
  );
  // Relative times never break across lines, so their spaces are non-breaking.
  expect(described?.textContent).toMatch(/2\shours\sago/);
  expect(pc.ipAddress).toBeNull();
  expect(requests).toContain(`GET ${SESSIONS}?limit=100`);
});

test("reads every page of the list", async () => {
  const [here, phone] = getListSessionsResponseMock().sessions;
  server.use(
    getListSessionsMockHandler(({ request }) =>
      new URL(request.url).searchParams.get("cursor") === "bmV4dA"
        ? { sessions: [phone], nextCursor: null }
        : { sessions: [here], nextCursor: "bmV4dA" },
    ),
  );
  const view = draw();

  await view.findByRole("button", { name: "Sign out OpenBot Mobile on iOS" });
  expect(rows(view)).toHaveLength(2);
  expect(requests).toContain(`GET ${SESSIONS}?limit=100&cursor=bmV4dA`);
});

test("signing another device out asks first, then ends that session alone and its row goes", async () => {
  const { ended, phone } = signedIn();
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Sign out OpenBot Mobile on iOS" }),
  );
  // Asked first: nothing is ended by the row's button.
  const dialog = await view.findByRole("dialog");
  expect(ended).toEqual([]);

  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Sign out OpenBot Mobile on iOS" }),
    ).toBeNull(),
  );
  expect(ended).toHaveLength(1);
  expect(ended[0].id).toBe(phone.id);
  expect(ended[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(requests).toContain(`DELETE ${SESSIONS}/${phone.id}`);
  expect(view.queryByRole("dialog")).toBeNull();
  expect(rows(view)).toHaveLength(2);
});

test("Cancel ends nothing", async () => {
  const { ended } = signedIn();
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Sign out Chrome on Windows" }),
  );
  const dialog = await view.findByRole("dialog");
  // Focus starts on Cancel, so a stray Enter never signs anybody out.
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  fireEvent.click(cancel);

  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(ended).toEqual([]);
  expect(requests.filter((line) => line.startsWith("DELETE"))).toEqual([]);
  expect(rows(view)).toHaveLength(3);
});

test("a device already signed out elsewhere is gone, not an error", async () => {
  const { endElsewhere, phone } = signedIn();
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Sign out OpenBot Mobile on iOS" }),
  );
  const dialog = await view.findByRole("dialog");
  // Ended in another tab while the dialog was open: the API now answers 404 SESSION_NOT_FOUND.
  endElsewhere(phone.id);
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));

  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(view.queryByRole("alert")).toBeNull();
  expect(
    view.queryByRole("button", { name: "Sign out OpenBot Mobile on iOS" }),
  ).toBeNull();
  expect(requests).toContain(`DELETE ${SESSIONS}/${phone.id}`);
});

test("any other refusal is said in the dialog, and the device stays listed", async () => {
  signedIn();
  // A 404 that isn't the API's own (a proxy, a missing route) says nothing about the session.
  server.use(
    http.delete(
      `*${SESSIONS}/:sessionId`,
      () => new HttpResponse(null, { status: 404 }),
    ),
  );
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Sign out Chrome on Windows" }),
  );
  const dialog = await view.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));

  await within(dialog).findByRole("alert");
  // Still open, so the refusal is read where the person asked, and the device is still listed.
  expect(view.getByRole("dialog")).toBe(dialog);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(
    view.getByRole("button", { name: "Sign out Chrome on Windows" }),
  ).toBeTruthy();
  expect(rows(view)).toHaveLength(3);
});

test("Sign out of all other devices asks first, ends every other session and never this one", async () => {
  const { ended, here, phone, pc } = signedIn();
  const view = draw();

  fireEvent.click(
    await view.findByRole("button", { name: "Sign out of all other devices" }),
  );
  const dialog = await view.findByRole("dialog");
  expect(ended).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));

  await waitFor(() => expect(rows(view)).toHaveLength(1));
  expect(ended.map((one) => one.id).sort()).toEqual([phone.id, pc.id].sort());
  expect(requests).not.toContain(`DELETE ${SESSIONS}/${here.id}`);
  // Only this device is left, so there is nothing more to sign out.
  expect(
    view.queryByRole("button", { name: "Sign out of all other devices" }),
  ).toBeNull();
  expect(rows(view)[0]?.textContent).toContain("This device");
});

test("signed in only here, there is nothing to sign out", async () => {
  const [here] = getListSessionsResponseMock().sessions;
  server.use(
    getListSessionsMockHandler({ sessions: [here], nextCursor: null }),
  );
  const view = draw();

  await waitFor(() => expect(rows(view)).toHaveLength(1));
  expect(view.queryByRole("button")).toBeNull();
});

test("an OpenBot with no sign-in says so in a sentence, not as an error, with nothing to press", async () => {
  server.use(
    http.get(`*${SESSIONS}`, () =>
      problem(
        503,
        "SIGN_IN_UNAVAILABLE",
        "This OpenBot signs nobody in, so it has no sessions.",
      ),
    ),
  );
  const view = draw();

  await view.findByText("Sign-in isn't available on this OpenBot");
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("button")).toBeNull();
});

test("any other 503 is a failure to load, not the missing feature", async () => {
  server.use(
    http.get(
      `*${SESSIONS}`,
      () => new HttpResponse("bad gateway", { status: 503 }),
    ),
  );
  const view = draw();

  // The app's client tries a failed read once more before it says so.
  await view.findByRole("alert", {}, { timeout: 4000 });
  expect(view.queryByRole("button")).toBeNull();
});

test("signed in as an app, it says the list is in the browser and lists nothing", async () => {
  server.use(
    http.get(`*${SESSIONS}`, () =>
      problem(
        403,
        "PERMISSION_DENIED",
        "An API key or an app can't manage API keys or sessions. Sign in to OpenBot to do this.",
      ),
    ),
  );
  const view = draw();

  await view.findByText(
    "See where you're signed in from OpenBot in your browser.",
  );
  expect(view.queryByRole("alert")).toBeNull();
  expect(rows(view)).toHaveLength(0);
});

test("Settings lists it in You, just before API keys, and not in the personal edition, which signs nobody in", () => {
  const team = settingsSidebarItems("team");
  const at = team.findIndex((item) => item.linkOptions.to === SESSIONS_PATH);
  expect(at).toBeGreaterThan(-1);
  expect(team[at]?.group).toBe("you");
  expect(team[at + 1]?.linkOptions.to).toBe("/settings/api-keys");
  expect(
    settingsSidebarItems("personal").some(
      (item) => item.linkOptions.to === SESSIONS_PATH,
    ),
  ).toBe(false);
});

/*
 * A row names where a session signed in from the user agent the API keeps, as the browser or app
 * named itself. Real agents, as Chrome, Safari, Edge, Firefox and OpenBot's apps send them.
 */
test.each([
  [CHROME_ON_WINDOWS, "Chrome on Windows", "computer"],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Safari on macOS",
    "computer",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    "Microsoft Edge on Windows",
    "computer",
  ],
  [
    "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Firefox on Linux",
    "computer",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    "Safari on iOS",
    "phone",
  ],
  [
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    "Chrome on Android",
    "phone",
  ],
  ["OpenBot/1.0.3 (iPhone; iOS 19.1)", "OpenBot Mobile on iOS", "phone"],
  ["OpenBot/1 CFNetwork/1568.100.1 Darwin/24.0.0", "OpenBot Mobile", "phone"],
  ["OpenBot/desktop", "OpenBot Desktop", "computer"],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    "Browser on macOS",
    "computer",
  ],
  ["curl/8.4.0", "Unknown device", "unknown"],
  [null, "Unknown device", "unknown"],
] as const)("a session signed in with %p is %p", (agent, name, kind) => {
  expect(sessionDevice(agent)).toEqual({ name, kind });
});
