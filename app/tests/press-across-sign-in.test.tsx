import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { CONNECT_PRESSED } from "@/lib/connections/connect-press";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { serviceTermsQueryOptions } from "@/lib/service-terms/queries";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as ConnectedAccountRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as SignRoute } from "@/routes/sign";
import { type AppsFixture, answerAppsApi, type TodayServer } from "./apps-api";
import {
  confirmationResponse,
  connectionPage,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
  startResponse,
} from "./connections-api";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * A PRESS SURVIVES A SIGN-IN OR A REDIRECT BETWEEN IT AND ITS ACTION; AN ADDRESS ALONE STARTS NOTHING.
 *
 * Opening a connector's page connects nothing; a press does, carried to the page in router state
 * (lib/connections/connect-press.ts). Router state doesn't survive a redirect, so a press with a
 * sign-in or a gate in between was lost: somebody who pressed Connect, then Allow at the app in a
 * browser signed in to nobody, was asked to sign in to OpenBot and then had to press Connect again.
 * Now whatever sends the press elsewhere first leaves a one-time mark for that page and that person
 * (OpenBot's server on the consent's way back, or the app's own gates), and the page goes on with it
 * once. The same address pasted, reloaded or reached again still starts nothing.
 *
 * Through the real sign-in gate (`_authed`) and the real app's page, in front of a real HTTP server
 * on this computer that answers as OpenBot does. What is sent is recorded.
 */

const NativeResponse = globalThis.Response;
const ORGANIZATION = "/api/v2/organizations/default";
const PERSON = "bea";
/** An app that takes a key: its press opens the key form, after the connect is sent. */
const APP = "perplexityai";
const PAGE = `/connections/${APP}`;
/** The mark, as OpenBot's server names it on plain http. */
const MARK = "openbot_connect_pressed";

const app: TodayServer = {
  authScheme: "API_KEY",
  id: APP,
  title: "Perplexity",
  url: `composio://${APP}`,
  summary: "",
  docsUrl: "",
  provenance: "composio",
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: null,
  dynamicClient: false,
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
  tools: [],
  withdrawn: [],
};

const DEPLOYMENT: AppsFixture = {
  catalogue: [],
  servers: [app],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: true,
  provider: "composio",
  authorizesPerAction: false,
};

let openbot: ReturnType<typeof Bun.serve>;
let signedIn: boolean;
let termsNeeded: boolean;
/** Every connect sent, by its path. */
let connects: string[];

function answer(request: Request): Response {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  if (path === `${ORGANIZATION}/deployment`)
    return NativeResponse.json(
      GetDeploymentResponse.parse({
        ...getGetDeploymentResponseMock(),
        edition: "team",
        authProviders: ["google"],
        hostedSignIn: true,
        ssoConfigured: false,
        ssoRequired: false,
      }),
    );
  if (!signedIn)
    return NativeResponse.json(
      { status: 401, code: "UNAUTHENTICATED", detail: "Sign in to OpenBot." },
      { status: 401, headers: { "content-type": "application/problem+json" } },
    );
  if (path === "/api/v2/people/me/organizations")
    return NativeResponse.json(
      ListOrganizationsResponse.parse({
        organizations: [
          {
            id: "default",
            slug: "acme",
            name: "Acme",
            role: "member",
            active: true,
            personal: false,
          },
        ],
        canCreate: false,
        nextCursor: null,
      }),
    );
  if (path === `${ORGANIZATION}/people/me`)
    return NativeResponse.json({
      person: {
        id: PERSON,
        email: "bea@example.com",
        name: "Bea Lund",
        needsName: false,
        image: null,
        role: "member",
        onboarding: null,
      },
      openbotVersion: null,
    });
  if (path === `${ORGANIZATION}/shortened-tool-names`)
    return NativeResponse.json({ names: {} });
  if (path === `${ORGANIZATION}/people/me/terms`)
    return NativeResponse.json({
      current: null,
      accepted: null,
      acceptanceNeeded: termsNeeded,
    });
  if (path === `${ORGANIZATION}/people/me/ai-connection`)
    return NativeResponse.json({
      connection: null,
      organization: { ready: true, provider: null },
      uses: "organization",
      required: true,
      available: true,
      signIns: [],
    });
  if (path === MY_CONNECTIONS_PATH && method === "GET")
    return connectionPage([]);
  if (path.endsWith("/connect") && method === "POST") {
    connects.push(path);
    return startResponse({
      fields: [
        {
          name: "generic_api_key",
          label: "API Key",
          help: "Your Perplexity API key.",
          required: true,
          secret: true,
        },
      ],
    });
  }
  if (path.endsWith("/confirm") && method === "POST")
    return confirmationResponse(false);
  const apps = answerAppsApi(request.url, { method }, DEPLOYMENT);
  if (apps) return apps;
  return NativeResponse.json(
    { status: 404, code: "NOT_FOUND", detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

/*
 * The page's exported `Route` is wired under stand-in parents here, and put back after: `.update()`
 * merges into the live object, which every other file in this bun process shares.
 */
function captureRouteState(route: object): Record<string, unknown> {
  return { ...route, options: { ...(route as { options: object }).options } };
}
function restoreRouteState(
  route: object,
  snapshot: Record<string, unknown>,
): void {
  for (const key of Object.keys(route))
    if (!(key in snapshot)) delete (route as Record<string, unknown>)[key];
  Object.assign(route, snapshot);
}
const pristineRouteState = captureRouteState(ConnectedAccountRoute);

beforeAll(() => {
  openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
});
beforeEach(() => {
  signedIn = true;
  termsNeeded = false;
  connects = [];
  setCurrentOrganization(undefined);
  queryClient.clear();
  localStorage.clear();
  sessionStorage.clear();
  // biome-ignore lint/suspicious/noDocumentCookie: no mark left by the test before.
  document.cookie = `${MARK}=; Path=/; Max-Age=0`;
  globalThis.fetch = pageFetch();
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  restoreRouteState(
    ConnectedAccountRoute,
    captureRouteState(pristineRouteState),
  );
  queryClient.clear();
  globalThis.fetch = nativeFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
  setCurrentOrganization("default");
});

/** The real sign-in gate in front of the real app's page, a stub home and terms, and the real sign-in screen. */
function openApp(start: string) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const gate = AuthedRoute.options as unknown as Record<string, unknown>;
  const authed = createRoute({
    id: "_authed",
    getParentRoute: () => root,
    component: Outlet,
    ...{ beforeLoad: gate.beforeLoad, errorComponent: gate.errorComponent },
  } as never) as unknown as AnyRoute;
  const page = (path: string, name: string) =>
    createRoute({
      getParentRoute: () => authed,
      path,
      component: () => <h1>{name}</h1>,
    } as never) as unknown as AnyRoute;
  const frame = createRoute({
    id: "_app",
    getParentRoute: () => authed,
    component: Outlet,
  } as never) as unknown as AnyRoute;
  const connections = createRoute({
    path: "/connections",
    getParentRoute: () => frame,
    component: Outlet,
  } as never) as unknown as AnyRoute;
  const list = createRoute({
    path: "/",
    getParentRoute: () => connections,
    component: () => null,
  } as never) as unknown as AnyRoute;
  const appPage = (
    ConnectedAccountRoute as unknown as {
      update: (options: unknown) => AnyRoute;
    }
  ).update({
    id: "/$key",
    path: "/$key",
    getParentRoute: () => connections,
  });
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
    routeTree: root.addChildren([
      authed.addChildren([
        page("/", "Home"),
        page("/terms", "The terms"),
        page("/onboarding", "Onboarding"),
        frame.addChildren([connections.addChildren([list, appPage])]),
      ]),
      signIn,
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** The mark OpenBot's server leaves on a consent's way back to a browser signed in to nobody. */
function markLeftByServer(page: string, user: string) {
  // biome-ignore lint/suspicious/noDocumentCookie: the cookie the browser keeps from the server's Set-Cookie.
  document.cookie = `${MARK}=${encodeURIComponent(JSON.stringify({ page, user }))}; Path=/; SameSite=Lax; Max-Age=600`;
}

const marked = () =>
  document.cookie.split(";").some((pair) => pair.trim().startsWith(`${MARK}=`));

/** Long enough for an arrival's connect to have gone out, were one going to. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe("a press, then a sign-in, then the page", () => {
  test("Connect, then Allow in a browser signed in to nobody: after sign-in the page goes on with the connect, once", async () => {
    // Where OpenBot's server sends that browser after sign-in, with its mark beside it.
    markLeftByServer(PAGE, PERSON);
    const first = openApp(`${PAGE}?connect=true`);
    expect(
      await first.view.findByRole("dialog", {}, { timeout: 5000 }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(connects).toEqual([myConnectionPath(APP, "connect")]),
    );
    // Taken: the mark is gone, and the address asks for nothing.
    expect(marked()).toBe(false);
    await waitFor(() =>
      expect(first.router.state.location.searchStr).not.toContain("connect"),
    );
    first.view.unmount();

    // The same address again (pasted, reloaded, reached by Back): nothing starts, Connect is ready.
    const again = openApp(`${PAGE}?connect=true`);
    const connect = await again.view.findByRole(
      "button",
      { name: "Connect" },
      { timeout: 5000 },
    );
    await settle();
    expect(connects).toEqual([myConnectionPath(APP, "connect")]);
    expect(again.view.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(connect);
  });

  test("a mark for somebody else, or for another page, starts nothing here", async () => {
    markLeftByServer(PAGE, "somebody-else");
    const theirs = openApp(`${PAGE}?connect=true`);
    await theirs.view.findByRole(
      "button",
      { name: "Connect" },
      { timeout: 5000 },
    );
    await settle();
    expect(connects).toEqual([]);
    // Taken all the same: it was for this page, and the next visit is a plain one.
    expect(marked()).toBe(false);
    theirs.view.unmount();

    markLeftByServer("/connections/gmail", PERSON);
    const other = openApp(`${PAGE}?connect=true`);
    await other.view.findByRole(
      "button",
      { name: "Connect" },
      { timeout: 5000 },
    );
    await settle();
    expect(connects).toEqual([]);
    // Left for the page it names.
    expect(marked()).toBe(true);
  });

  test("a bare link, with no press behind it, starts nothing", async () => {
    const { view } = openApp(`${PAGE}?connect=true`);
    const connect = await view.findByRole(
      "button",
      { name: "Connect" },
      { timeout: 5000 },
    );
    await settle();
    expect(connects).toEqual([]);
    expect(document.activeElement).toBe(connect);
    fireEvent.click(connect);
    await waitFor(() =>
      expect(connects).toEqual([myConnectionPath(APP, "connect")]),
    );
  });
});

describe("a press the app's own gates send elsewhere first", () => {
  test("a press that the terms stop on its way goes on once they're agreed to", async () => {
    const { view, router } = openApp("/");
    await view.findByRole("heading", { name: "Home" }, { timeout: 5000 });
    // New terms since the page was drawn: the gate asks again, and stops the press's visit there.
    termsNeeded = true;
    queryClient.removeQueries({
      queryKey: serviceTermsQueryOptions().queryKey,
    });
    await router.navigate({
      to: "/connections/$key",
      params: { key: APP },
      state: CONNECT_PRESSED,
    } as never);
    await view.findByRole("heading", { name: "The terms" }, { timeout: 5000 });
    await settle();
    expect(connects).toEqual([]);
    const next = (router.state.location.search as { next?: string }).next ?? "";
    expect(new URL(next, location.href).pathname).toBe(PAGE);

    // Agreed: the terms screen takes them where they were headed, with no router state.
    termsNeeded = false;
    queryClient.removeQueries({
      queryKey: serviceTermsQueryOptions().queryKey,
    });
    await router.navigate({ href: next } as never);
    expect(await view.findByRole("dialog", {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() =>
      expect(connects).toEqual([myConnectionPath(APP, "connect")]),
    );
    expect(marked()).toBe(false);
  });

  test("a visit with no press behind it keeps nothing when a gate sends it elsewhere", async () => {
    const { view, router } = openApp("/");
    await view.findByRole("heading", { name: "Home" }, { timeout: 5000 });
    termsNeeded = true;
    queryClient.removeQueries({
      queryKey: serviceTermsQueryOptions().queryKey,
    });
    await router.navigate({
      to: "/connections/$key",
      params: { key: APP },
    } as never);
    await view.findByRole("heading", { name: "The terms" }, { timeout: 5000 });
    expect(marked()).toBe(false);
  });
});
