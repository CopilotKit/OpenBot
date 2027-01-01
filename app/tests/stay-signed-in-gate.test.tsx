import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { authKeys, currentUserQueryOptions } from "@/lib/auth/queries";
import { rememberSignedIn, wasSignedIn } from "@/lib/auth/was-signed-in";
import { askWhetherOpenBotAnswers } from "@/lib/deployment/queries";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as SignRoute } from "@/routes/sign";
import { OrganizationsServed } from "./organizations-served";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * STAYING SIGNED IN THROUGH A BAD NETWORK. Reported as a P0: "OpenBot logged me out when I had bad
 * internet". A person stays signed in through no network, a flaky one, a captive portal and an
 * OpenBot that is down for a while, like any mail app. A sign-in ends only when OpenBot itself says
 * so: a 401 in OpenBot's own answer (lib/auth/signed-out.ts).
 *
 * The OpenBot is a real HTTP server on this computer, and the app is the real signed-in gate
 * (`_authed`: its checks, its pending state with the connection line, its error screen) in front of
 * a home that shows the line as every frame does, and the real sign-in screen. The network between
 * them fails as a browser's does (`fetch` rejects with a TypeError), and OpenBot or something in
 * its place answers as each case says. Inside OpenBot Desktop, the desktop app stands in at
 * `window.__TAURI_INTERNALS__`, answering as its plugin does.
 */

const NativeResponse = globalThis.Response;
let openbot: ReturnType<typeof Bun.serve>;

/** What answers a request for the person: OpenBot, or something in its place. */
type Answering =
  | "signed-in"
  | "signed-out"
  /** A captive portal's sign-in page, a 200 in HTML, for every address. */
  | "portal"
  /** A gateway's error page in front of OpenBot: a 502 in HTML. */
  | "gateway"
  /** OpenBot broke: a 500 in its own words. */
  | "broken"
  /** Too many requests from this person for now. */
  | "busy"
  /** OpenBot Desktop's relay: the OpenBot it carries requests to did not answer. */
  | "relay"
  /** OpenBot's 403: the sign-in lacks a scope OpenBot now needs (`insufficient_scope`). */
  | "scope";
let answering: Answering;
/** The network between the page and OpenBot. */
let network: "up" | "down";
/** Every request that reached OpenBot, by path. */
let asked: string[];

const json = (status: number, body: unknown) =>
  NativeResponse.json(body, {
    status,
    headers: { "content-type": "application/problem+json" },
  });

/** The person's organizations, as the server lists them (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed(() => [
  {
    id: "org_acme",
    slug: "acme",
    name: "Acme",
    role: "member",
    personal: false,
  },
]);

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const listed = ORGANIZATIONS.answer(request);
  asked.push(path);
  if (answering === "portal")
    return new NativeResponse(
      "<!doctype html><html><body><h1>Welcome to Airport Wi-Fi</h1><a href='/login'>Accept and connect</a></body></html>",
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  if (answering === "gateway")
    return new NativeResponse(
      "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>",
      { status: 502, headers: { "content-type": "text/html" } },
    );
  if (answering === "relay")
    return new NativeResponse("OpenBot could not be reached.", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  // The one read OpenBot answers for everybody, the organization's as well (which design to draw).
  if (
    path === "/api/v2/organizations/default/deployment" ||
    path === "/api/v2/organizations/org_acme/deployment"
  )
    return NativeResponse.json(
      GetDeploymentResponse.parse({
        ...getGetDeploymentResponseMock(),
        edition: "team",
        authProviders: ["google"],
        hostedSignIn: false,
        ssoConfigured: false,
        ssoRequired: false,
        redesign: false,
      }),
    );
  if (answering === "broken")
    return json(500, {
      status: 500,
      code: "INTERNAL",
      detail: "Something went wrong.",
    });
  if (answering === "busy")
    return new NativeResponse(
      JSON.stringify({ status: 429, detail: "Too many requests." }),
      {
        status: 429,
        headers: {
          "content-type": "application/problem+json",
          "retry-after": "1",
        },
      },
    );
  if (answering === "scope")
    return NativeResponse.json(
      {
        status: 403,
        code: "insufficient_scope",
        detail: "This sign-in doesn't allow that any more.",
      },
      {
        status: 403,
        headers: {
          "content-type": "application/problem+json",
          "www-authenticate":
            'Bearer error="insufficient_scope", scope="openbot:people"',
        },
      },
    );
  if (answering === "signed-out")
    return json(401, {
      status: 401,
      code: "AUTH_UNAUTHENTICATED",
      detail: "Authentication required.",
    });
  if (listed) return NativeResponse.json(listed);
  if (path === "/api/v2/organizations/org_acme/people/me")
    return NativeResponse.json({
      person: {
        id: "bea",
        email: "bea@example.com",
        name: "Bea Lund",
        needsName: false,
        image: null,
        role: "member",
        onboarding: null,
      },
      openbotVersion: null,
    });
  if (path === "/api/v2/organizations/org_acme/shortened-tool-names")
    return NativeResponse.json({ names: {} });
  if (path === "/api/v2/organizations/org_acme/people/me/terms")
    return NativeResponse.json({
      current: null,
      accepted: null,
      acceptanceNeeded: false,
    });
  if (path === "/api/v2/organizations/org_acme/people/me/ai-connection")
    return NativeResponse.json({
      connection: null,
      organization: { ready: false, provider: null },
      uses: "personal",
      required: true,
      available: true,
      signIns: [],
    });
  return json(404, { status: 404, code: "NOT_FOUND", detail: "Not found." });
}

/** The page's fetch, failing as a browser's does while the network is down. */
function networkFetch(): typeof fetch {
  const page = pageFetch();
  return Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      if (network === "down")
        return Promise.reject(new TypeError("Failed to fetch"));
      return page(input, init);
    },
    { preconnect: nativeFetch.preconnect },
  ) as typeof fetch;
}

/** OpenBot Desktop connected to an OpenBot elsewhere, answering `sign_in_refused` with `refused`. */
let shellCalls: string[];
function inDesktop(refused: () => Promise<unknown>) {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      shellCalls.push(command.replace("plugin:openbot-desktop|", ""));
      if (command === "plugin:openbot-desktop|connection")
        return { mode: "connected", address: "https://openbot.example.com" };
      if (command === "plugin:openbot-desktop|sign_in_refused")
        return refused();
      if (command === "plugin:openbot-desktop|sign_out") return null;
      throw `openbot-desktop.${command} not allowed. Command not found`;
    },
    transformCallback: () => 0,
  };
}

/**
 * What a desktop app from before `sign_in_refused` answers it: Tauri 2's own refusals, word for word
 * (tauri 2.12.5, src/ipc/authority.rs and src/webview/mod.rs). A command it doesn't have, and one
 * its capabilities don't allow this page.
 */
const OLDER_DESKTOP_REFUSALS = [
  "openbot-desktop.sign_in_refused not allowed. Command not found",
  "openbot-desktop.sign_in_refused not allowed. Permissions associated with this command: openbot-desktop:allow-sign-in-refused",
  'openbot-desktop.sign_in_refused not allowed on window "main", webview "main", URL: http://127.0.0.1:3010/\n\nallowed on: [windows: "setup", URL: local]\n\nreferenced by: capability: setup, permission: allow-sign-in-refused',
  "Command plugin:openbot-desktop|sign_in_refused not allowed by ACL",
  "Command plugin:openbot-desktop|sign_in_refused not found",
];

let offline = false;

beforeAll(() => {
  openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => !offline,
  });
});
beforeEach(async () => {
  answering = "signed-in";
  network = "up";
  offline = false;
  asked = [];
  shellCalls = [];
  globalThis.fetch = networkFetch();
  // A page just loaded: no organization is known until the person's list answers. The server here
  // serves Acme alone, so the window never starts in another.
  setCurrentOrganization(undefined);
  // Whatever an earlier test left, OpenBot answered the last request.
  await askWhetherOpenBotAnswers();
  queryClient.clear();
  localStorage.clear();
  // Somebody who was signed in when this browser last used OpenBot.
  rememberSignedIn();
  asked = [];
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  network = "up";
  offline = false;
  answering = "signed-in";
  await askWhetherOpenBotAnswers();
  queryClient.clear();
  localStorage.clear();
  globalThis.fetch = nativeFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
  setCurrentOrganization("default");
});

/** A home that shows the person and the connection line, as every frame does. */
function Home() {
  const user = useQuery(currentUserQueryOptions());
  return (
    <main>
      <ConnectionBanner />
      <p>The app</p>
      {user.data ? <p>Signed in as {user.data.name}</p> : null}
    </main>
  );
}

/** The real signed-in gate in front of a home, and the real sign-in screen. */
function openApp() {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const gate = AuthedRoute.options as unknown as Record<string, unknown>;
  const authed = createRoute({
    id: "_authed",
    getParentRoute: () => root,
    component: Outlet,
    ...{
      beforeLoad: gate.beforeLoad,
      errorComponent: gate.errorComponent,
      pendingComponent: gate.pendingComponent,
      pendingMs: gate.pendingMs,
      pendingMinMs: gate.pendingMinMs,
    },
  } as never) as unknown as AnyRoute;
  const home = createRoute({
    getParentRoute: () => authed,
    path: "/",
    component: Home,
  } as never) as unknown as AnyRoute;
  const sign = SignRoute.options as unknown as Record<string, unknown>;
  const signIn = createRoute({
    getParentRoute: () => root,
    path: "/sign",
    ...{
      validateSearch: sign.validateSearch,
      beforeLoad: sign.beforeLoad,
      component: sign.component,
    },
  } as never) as unknown as AnyRoute;
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([home]), signIn]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

type View = ReturnType<typeof openApp>;
const line = (view: View) =>
  view.queryByRole("complementary", { name: "Connection" });
const host = () => `127.0.0.1:${openbot.port}`;
const signInScreen = (view: View) =>
  view.queryByRole("heading", { name: /sign in to/i });
const errorScreen = (view: View) =>
  view.queryByRole("button", { name: /try again/i });

/** Holds for `ms`, checking all the while that the person was never signed out. */
async function neverSignedOut(view: View, ms: number) {
  const until = Date.now() + ms;
  // Clock-bound on purpose: a hold proving the person stays signed in for the whole window, sampled
  // all the way through; it never waits for anything to happen.
  while (Date.now() < until) {
    expect(signInScreen(view)).toBeNull();
    expect(wasSignedIn()).toBe(true);
    expect(shellCalls).not.toContain("sign_out");
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  }
}

test("a real 401 from OpenBot still goes to the sign-in screen", async () => {
  answering = "signed-out";
  const view = openApp();
  await waitFor(() => expect(signInScreen(view)).not.toBeNull(), {
    timeout: 5000,
  });
  expect(wasSignedIn()).toBe(false);
});

test("load with no network: the offline line, never the sign-in or error screen, and in by itself when it's back", async () => {
  network = "down";
  const view = openApp();
  await waitFor(() => expect(line(view)).not.toBeNull(), { timeout: 5000 });
  expect(line(view)?.textContent).toBe(
    `You're offline, or ${host()} isn't answering. OpenBot will reconnect by itself.`,
  );
  await neverSignedOut(view, 1500);
  expect(errorScreen(view)).toBeNull();

  network = "up";
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 12_000 });
  await waitFor(() => expect(line(view)).toBeNull());
  expect(wasSignedIn()).toBe(true);
}, 20_000);

test("signed in, the network drops: still signed in, the offline line, and back when the network is", async () => {
  const view = openApp();
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 5000 });

  // The browser goes offline, and a read on screen fails at the network.
  network = "down";
  offline = true;
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
    await queryClient
      .refetchQueries({ queryKey: authKeys.currentUser() })
      .catch(() => undefined);
  });
  await waitFor(() =>
    expect(line(view)?.textContent).toBe(
      "You're offline. OpenBot will reconnect by itself.",
    ),
  );
  await neverSignedOut(view, 1000);
  // What was on screen stays.
  expect(view.queryByText("Signed in as Bea Lund")).not.toBeNull();

  // Back online: OpenBot is asked at once, and the line clears.
  network = "up";
  offline = false;
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await waitFor(() => expect(line(view)).toBeNull(), { timeout: 5000 });
  expect(view.queryByText("Signed in as Bea Lund")).not.toBeNull();
  expect(wasSignedIn()).toBe(true);
}, 15_000);

test("a captive portal's 200 page is never a sign-out: the line, then in once past it", async () => {
  answering = "portal";
  const view = openApp();
  await waitFor(() => expect(line(view)).not.toBeNull(), { timeout: 5000 });
  await neverSignedOut(view, 1500);
  expect(errorScreen(view)).toBeNull();

  answering = "signed-in";
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 12_000 });
  await waitFor(() => expect(line(view)).toBeNull());
}, 20_000);

test("a gateway's 502 page in front of OpenBot is never a sign-out: the line, then in", async () => {
  answering = "gateway";
  const view = openApp();
  await waitFor(() => expect(line(view)).not.toBeNull(), { timeout: 5000 });
  await neverSignedOut(view, 1000);

  answering = "signed-in";
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 12_000 });
}, 20_000);

test("OpenBot answering 500 is never a sign-out", async () => {
  answering = "broken";
  const view = openApp();
  await neverSignedOut(view, 3000);
});

test("OpenBot answering 429 is never a sign-out", async () => {
  answering = "busy";
  const view = openApp();
  await neverSignedOut(view, 3000);
  expect(asked.length).toBeGreaterThan(0);
});

test("a 401 that isn't OpenBot's own answer is never a sign-out", async () => {
  globalThis.fetch = Object.assign(
    async () =>
      new NativeResponse("Unauthorized", {
        status: 401,
        headers: { "content-type": "text/plain" },
      }),
    { preconnect: nativeFetch.preconnect },
  ) as typeof fetch;
  const view = openApp();
  await neverSignedOut(view, 2000);
});

test("inside OpenBot Desktop, the relay's 502 is never a sign-out: the line names the OpenBot, then in", async () => {
  inDesktop(() => Promise.resolve(null));
  answering = "relay";
  const view = openApp();
  await waitFor(() => expect(line(view)).not.toBeNull(), { timeout: 5000 });
  expect(line(view)?.textContent).toBe(
    "You're offline, or openbot.example.com isn't answering. OpenBot will reconnect by itself.",
  );
  await neverSignedOut(view, 1000);
  expect(shellCalls).not.toContain("sign_in_refused");

  answering = "signed-in";
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 12_000 });
}, 20_000);

test("inside OpenBot Desktop, a 401 asks the desktop app, and its ending the sign-in signs out", async () => {
  answering = "signed-out";
  inDesktop(() => Promise.resolve(null));
  const view = openApp();
  await waitFor(() => expect(signInScreen(view)).not.toBeNull(), {
    timeout: 5000,
  });
  expect(shellCalls).toContain("sign_in_refused");
  expect(shellCalls).not.toContain("sign_out");
  expect(wasSignedIn()).toBe(false);
});

test("inside OpenBot Desktop, Desktop can't reach OpenBot to renew: still signed in, the line, then asked again", async () => {
  answering = "signed-out";
  let refusals = 0;
  inDesktop(() => {
    refusals += 1;
    // By the time OpenBot answers again, Desktop has renewed the sign-in.
    answering = "signed-in";
    return Promise.reject("unreachable");
  });
  const view = openApp();
  await waitFor(() => expect(line(view)).not.toBeNull(), { timeout: 5000 });
  expect(line(view)?.textContent).toBe(
    "You're offline, or openbot.example.com isn't answering. OpenBot will reconnect by itself.",
  );
  await neverSignedOut(view, 1000);

  await view.findByText("Signed in as Bea Lund", {}, { timeout: 12_000 });
  expect(refusals).toBe(1);
  expect(shellCalls).not.toContain("sign_out");
  expect(wasSignedIn()).toBe(true);
}, 20_000);

test("inside OpenBot Desktop, a refusal that was stale (`signed-in`) is asked again, and in", async () => {
  answering = "signed-out";
  inDesktop(() => {
    answering = "signed-in";
    return Promise.reject("signed-in");
  });
  const view = openApp();
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 5000 });
  expect(shellCalls).toContain("sign_in_refused");
  expect(shellCalls).not.toContain("sign_out");
  expect(signInScreen(view)).toBeNull();
  expect(wasSignedIn()).toBe(true);
});

for (const refusal of OLDER_DESKTOP_REFUSALS)
  test(`inside an older OpenBot Desktop without the question, a 401 signs out as it always did: "${refusal.split("\n")[0]}"`, async () => {
    answering = "signed-out";
    inDesktop(() => Promise.reject(refusal));
    const view = openApp();
    await waitFor(() => expect(signInScreen(view)).not.toBeNull(), {
      timeout: 5000,
    });
    expect(shellCalls).toContain("sign_in_refused");
    expect(shellCalls).toContain("sign_out");
    expect(wasSignedIn()).toBe(false);
  });

test("inside OpenBot Desktop, OpenBot's 403 for a missing scope asks the desktop app as a 401 does", async () => {
  answering = "scope";
  inDesktop(() => Promise.resolve(null));
  const view = openApp();
  await waitFor(() => expect(signInScreen(view)).not.toBeNull(), {
    timeout: 5000,
  });
  expect(shellCalls).toContain("sign_in_refused");
  expect(shellCalls).not.toContain("sign_out");
  expect(errorScreen(view)).toBeNull();
});

test("inside OpenBot Desktop, a missing scope Desktop can't renew yet keeps the sign-in, and in once renewed", async () => {
  answering = "scope";
  inDesktop(() => {
    answering = "signed-in";
    return Promise.reject("signed-in");
  });
  const view = openApp();
  await view.findByText("Signed in as Bea Lund", {}, { timeout: 5000 });
  expect(shellCalls).toContain("sign_in_refused");
  expect(wasSignedIn()).toBe(true);
});

test("in a browser, OpenBot's 403 for a missing scope stays a refusal: never a sign-out", async () => {
  answering = "scope";
  const view = openApp();
  await neverSignedOut(view, 3000);
  expect(shellCalls).toEqual([]);
}, 10_000);

test("a refusal from the question itself is never taken for an older Desktop", async () => {
  const { signInRefusedThroughDesktop } = await import("@/lib/auth/mutations");
  for (const [said, answer] of [
    ["unreachable", "unreachable"],
    ["signed-in", "signed-in"],
    ["unreachable: OpenBot was not found at that address", "unreachable"],
    ["Couldn't renew the sign-in: not allowed right now", "unreachable"],
  ] as const) {
    shellCalls = [];
    inDesktop(() => Promise.reject(said));
    expect(await signInRefusedThroughDesktop()).toBe(answer);
    expect(shellCalls).not.toContain("sign_out");
  }
});
