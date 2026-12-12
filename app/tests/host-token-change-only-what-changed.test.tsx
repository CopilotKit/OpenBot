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
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HostTokenPage } from "@/components/manage/host-token-page";
import { replaceApp } from "@/lib/api/generated/apps/apps";
import { ReplaceAppBody } from "@/lib/api/generated/apps/apps.zod";
import type { ReplaceAppRequest } from "@/lib/api/generated/model";
import { setHostTokenMutationOptions } from "@/lib/apps/mutations";
import { appKeys } from "@/lib/apps/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayServer,
} from "./apps-api";
import { connectionPage, connectionsCall } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A CHANGE TO HOW A SERVER IS REACHED AS THE PERSON SENDS ONLY WHAT CHANGED.
 *
 * The same lost update as a routine's (dogfooding, 1.2.18): a screen open in two tabs, tab A changes
 * one thing and saves, tab B changes another and saves, and tab A's change is gone. The Reach as the
 * person asking screen sent replaceApp with the server's name and address as it had read them, so a
 * tab opened before a rename put the old name back. Every major API's partial update sends and keeps
 * only the fields given (Google AIP-134, Microsoft Graph, GitHub, Notion, Stripe), and so does this
 * screen now, where the server says it takes one (`partialAppChanges`).
 *
 * The server is faked at the fetch boundary with replaceApp's own rules (putAtAddress): a title or
 * url left out keeps what the server has (refused on a server older than partialAppChanges, as it
 * refused then), hostToken left out keeps the one it has, null takes it away, and one sent replaces
 * it whole. Every body is checked against the spec's schema. Tab A is a second cache, as a second
 * tab has; tab B is the screen itself.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const FIRST_ENDPOINT = "https://auth.example.com/oauth/token";
const NEW_ENDPOINT = "https://login.example.com/oauth2/token";

/** Orders, added by its address and reached as the person through the host app. */
const orders: TodayServer = {
  id: "orders",
  title: "Orders",
  vendor: "orders.example.com",
  url: "https://orders.example.com/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "admin@example.com",
  dynamicClient: false,
  signIn: false,
  authScheme: null,
  tools: [],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
  hostTokenEndpoint: FIRST_ENDPOINT,
  hostTokenScope: "orders:read",
};

let stored: TodayServer = orders;
/** Each replaceApp body, in the order the server took them. */
let replaced: ReplaceAppRequest[] = [];
/** Whether the server says it takes a replaceApp naming only what changes. */
let offers = true;

function refusal(detail: string) {
  return Response.json(
    {
      type: "https://open.bot/errors/validation-error",
      title: detail,
      status: 400,
      detail,
      code: "VALIDATION_ERROR",
      category: "validation",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
    },
    { status: 400, headers: { "content-type": "application/problem+json" } },
  );
}

const originalFetch = global.fetch;
beforeEach(() => {
  stored = orders;
  replaced = [];
  offers = true;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PUT" && path === `${APPS_PATH}/${stored.id}`) {
        const body = JSON.parse(String(init?.body)) as ReplaceAppRequest;
        // The spec's own schema, as the server validates it.
        if (!ReplaceAppBody.safeParse(body).success)
          return refusal("Not a replaceApp body.");
        // A server older than partialAppChanges needs both, as its schema said.
        if (!offers && (body.title === undefined || body.url === undefined))
          return refusal("title and url are required.");
        replaced.push(body);
        stored = {
          ...stored,
          ...(body.title === undefined ? {} : { title: body.title }),
          ...(body.url === undefined ? {} : { url: body.url }),
          ...(body.hostToken === undefined
            ? {}
            : {
                hostTokenEndpoint: body.hostToken?.tokenEndpoint ?? null,
                hostTokenScope: body.hostToken?.scope ?? null,
              }),
        };
        return Response.json(appBody(stored));
      }
      const call = connectionsCall(input, init);
      if (call?.operation === "list") return connectionPage([]);
      const apps = answerAppsApi(input, init, { servers: [stored] });
      if (apps) return apps;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

function capabilities() {
  return {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team" as const,
    hostTokenApps: true,
    partialAppChanges: offers,
  };
}

const ADMIN = {
  id: "usr_admin",
  email: "admin@example.com",
  name: "admin",
  role: "admin",
} as never;

/** A tab's own cache, with what every screen's frame has read already. */
function tabCache() {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  cache.setQueryData(deploymentKeys.capabilities(), capabilities());
  cache.setQueryData(authKeys.currentUser(), ADMIN);
  return cache;
}

/** Tab B: Admin → Apps → Orders → Reach as the person asking, opened now. */
async function openTabB() {
  const cache = tabCache();
  const root = createRootRoute({ component: Outlet });
  const screen = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key/host-token",
    component: function Screen() {
      const { key } = useParams({ strict: false }) as { key?: string };
      return <HostTokenPage pluginKey={key ?? ""} />;
    },
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key",
    component: () => <p>The app's page</p>,
  });
  const history = createMemoryHistory({
    initialEntries: ["/admin/plugins/orders/host-token"],
  });
  const router = createRouter({
    routeTree: root.addChildren([page, screen]),
    history,
  });
  const view = render(
    <QueryClientProvider client={cache}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const endpoint = (await view.findByLabelText(
    "Token endpoint",
  )) as HTMLInputElement;
  await settleReactWork();
  expect(endpoint.value).toBe(FIRST_ENDPOINT);
  return { view, history, cache, user: userEvent.setup({ document }) };
}

/** In tab B, change only the token endpoint and press Save. */
async function tabBChangesTheEndpoint(
  tab: Awaited<ReturnType<typeof openTabB>>,
) {
  const endpoint = tab.view.getByLabelText("Token endpoint");
  // Into the field first, as a person does.
  await tab.user.click(endpoint);
  await tab.user.clear(endpoint);
  await tab.user.type(endpoint, NEW_ENDPOINT);
  await tab.user.click(tab.view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(tab.history.location.pathname).toBe("/admin/plugins/orders"),
  );
}

describe("Reach as the person asking, open in two tabs", () => {
  test("a tab opened before a rename keeps the new name when it changes the token endpoint", async () => {
    const tabB = await openTabB();
    // Tab A, or anybody with the API, renames the server.
    await replaceApp(
      "default",
      "orders",
      { title: "Orders (EU)" },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    expect(stored.title).toBe("Orders (EU)");

    await tabBChangesTheEndpoint(tabB);

    // Tab B sent how it is reached alone, and the name tab A gave it stands.
    expect(replaced).toHaveLength(2);
    expect(replaced[1]).toEqual({
      hostToken: { tokenEndpoint: NEW_ENDPOINT, scope: "orders:read" },
    });
    expect(stored).toMatchObject({
      title: "Orders (EU)",
      url: orders.url,
      hostTokenEndpoint: NEW_ENDPOINT,
      hostTokenScope: "orders:read",
    });
  });

  test("a scope tab A saved stays when tab B, opened before it, changes only the token endpoint", async () => {
    const tabB = await openTabB();
    const tabA = tabCache();
    await new MutationObserver(tabA, setHostTokenMutationOptions(tabA)).mutate({
      id: "orders",
      hostToken: { scope: "orders:write" },
    });
    tabA.clear();
    expect(replaced).toEqual([
      { hostToken: { tokenEndpoint: FIRST_ENDPOINT, scope: "orders:write" } },
    ]);
    // Tab B has not read the server again: it still shows the scope it opened with.
    expect((tabB.view.getByLabelText(/^Scope/) as HTMLInputElement).value).toBe(
      "orders:read",
    );

    await tabBChangesTheEndpoint(tabB);

    expect(replaced[1]).toEqual({
      hostToken: { tokenEndpoint: NEW_ENDPOINT, scope: "orders:write" },
    });
    expect(stored).toMatchObject({
      title: orders.title,
      hostTokenEndpoint: NEW_ENDPOINT,
      hostTokenScope: "orders:write",
    });
  });

  test("a tab that read the server again after the other tab's change still sends only how it is reached", async () => {
    const tabB = await openTabB();
    await replaceApp(
      "default",
      "orders",
      { title: "Orders (EU)", hostToken: { tokenEndpoint: FIRST_ENDPOINT } },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    await act(async () => {
      await tabB.cache.invalidateQueries({ queryKey: appKeys.all });
    });
    await settleReactWork();

    await tabBChangesTheEndpoint(tabB);

    expect(replaced[1]).toEqual({
      hostToken: { tokenEndpoint: NEW_ENDPOINT },
    });
    expect(stored).toMatchObject({
      title: "Orders (EU)",
      hostTokenEndpoint: NEW_ENDPOINT,
      hostTokenScope: null,
    });
  });

  test("stopping sends hostToken null alone", async () => {
    const tabB = await openTabB();
    await tabB.user.click(tabB.view.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(replaced).toEqual([{ hostToken: null }]));
    expect(stored).toMatchObject({
      title: orders.title,
      url: orders.url,
      hostTokenEndpoint: null,
    });
  });

  /*
   * A server older than partialAppChanges needs the title and url on every replaceApp, and refuses
   * one without them. There a change still sends both, read from the server at the press rather
   * than from what the screen opened with, so a rename made since stands there too.
   */
  test("against a server that needs the title and url, a change sends them as the server has them now", async () => {
    offers = false;
    const tabB = await openTabB();
    await replaceApp(
      "default",
      "orders",
      { title: "Orders (EU)", url: orders.url },
      { "Idempotency-Key": crypto.randomUUID() },
    );

    await tabBChangesTheEndpoint(tabB);

    expect(replaced[1]).toEqual({
      title: "Orders (EU)",
      url: orders.url,
      hostToken: { tokenEndpoint: NEW_ENDPOINT, scope: "orders:read" },
    });
    expect(stored.title).toBe("Orders (EU)");
  });
});
