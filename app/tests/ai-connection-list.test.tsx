/**
 * Settings → AI providers: several AI connections at once (plans/multiple-ai-connections-spec.md,
 * step 2), each on a page of its own (`openbot-screen-layout`, Screens, Not Dialogs).
 *
 * The list (the organization's, and a person's own on OpenBot Cloud) has one row per connection,
 * each a link to its page, tags the default once there are two, and links to the page that connects
 * another. A provider's page makes it the default, changes it and disconnects it. Against a server
 * older than the list (404) the section draws the one row it drew before.
 *
 * `fetch` is a fake of the API at /api/v2/organizations/default: every answer is parsed with the
 * generated response schema and every body with the generated request schema, so a request the
 * spec doesn't allow fails here as it would against the server.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionProvider,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  ConnectAiConnectionBody,
  ConnectAiConnectionResponse,
  FinishAiSignInBody,
  FinishPersonalAiSignInBody,
  GetAiConnectionResponse,
  GetAiSignInResponse,
  GetModelCatalogueResponse,
  GetPersonalAiConnectionResponse,
  GetPersonalAiSignInResponse,
  ListAiConnectionsResponse,
  MakeAiConnectionDefaultResponse,
  ReplaceAiConnectionBody,
  ReplaceAiConnectionResponse,
  StartAiSignInBody,
  StartAiSignInResponse,
  StartPersonalAiSignInBody,
  StartPersonalAiSignInResponse,
} from "@/lib/api/generated/models/models.zod";
import { queryClient } from "@/query-client";
import { catalogueView, providerCatalogue } from "./models-api";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
const {
  ChangeProviderPage,
  ConnectProviderPage,
  ProviderPage,
  ProvidersSettingsPage,
} = await import("@/components/settings/provider-pages");
const { ProviderSection } = await import(
  "@/components/admin/controls/model-sections"
);
const { ProviderPathsContext, providerPaths, providerSearch, scopeOf } =
  await import("@/lib/ai-connection/paths");
const { ownAiConnections } = await import("@/lib/ai-connection/queries");
const { USES_ORGANIZATION } = await import(
  "@/components/settings/ai-connection-list"
);
const { reconnectPath } = await import(
  "@/components/channels/stopped-connection-notice"
);

const NativeResponse = globalThis.Response;
const ORG = "/api/v2/organizations/default";

function entry(
  provider: AiConnectionProvider,
  overrides: Partial<AiConnectionEntry> = {},
): AiConnectionEntry {
  return {
    id: provider,
    provider,
    login: provider === "anthropic" ? "plan" : "api-key",
    model: null,
    endpointHost: null,
    isDefault: false,
    ready: true,
    problem: null,
    connectedAt: "2026-11-20T09:00:00.000Z",
    ...overrides,
  };
}

const ORG_CONNECTION: AiConnection = {
  provider: "anthropic",
  login: "plan",
  model: null,
  endpointHost: null,
  keySet: false,
  ready: true,
  source: "stored",
  editable: true,
  saved: [],
  changedAt: "2026-11-20T09:00:00.000Z",
};

/** The person's own AI on OpenBot Cloud, available. */
const PERSONAL: PersonalAiConnection = {
  connection: { ...ORG_CONNECTION, editable: true },
  organization: { ready: false, provider: null },
  uses: "personal",
  required: true,
  available: true,
  signIns: ["openai", "anthropic"],
};

type Call = { method: string; path: string; body?: unknown };

let calls: Call[];
/** The organization's connection in use, as getAiConnection answers it. */
let orgConnection: AiConnection;
/** The organization's list, or null for a server older than it (404). */
let orgList: AiConnectionEntry[] | null;
let orgSignIns: AiConnectionProvider[];
/** The person's own list, or null for 404. */
let personalList: AiConnectionEntry[] | null;
let personal: PersonalAiConnection | null;
/** Set: make-default is refused (409) because the connection stopped since the list was read. */
let stopsBeforeMakeDefault: AiConnectionEntry["problem"];
/** How long the person's AI takes to answer: a real server's reads after a change aren't all as quick. */
let personalDelay: number;
/** The sign-ins the person's own list names. */
let personalSignIns: AiConnectionProvider[];
/** Set: connecting is refused (422) with this sentence, as the server refuses a connection it checked. */
let connectRefusal: string | null;
/** The sign-in under way, as the server keeps it: one at a time, either list's. */
let signIn: { id: string; provider: AiConnectionProvider } | null;

function json(status: number, body: unknown) {
  return new NativeResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function notFound() {
  return new NativeResponse(
    JSON.stringify({
      type: "https://open.bot/errors/not-found",
      title: "Not found.",
      status: 404,
      detail: "Not found.",
      code: "NOT_FOUND",
    }),
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url,
    "http://127.0.0.1:3010",
  );
  const method = (init?.method ?? "GET").toUpperCase();
  const path = url.pathname;
  const body =
    typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, body });
  if (method === "GET" && catalogueView(url) === "offered") {
    // Only the working Gemini key makes pictures, whether it is the default or beside Claude.
    const google = orgList?.find(
      (one) =>
        one.provider === "google" && one.ready && one.login === "endpoint",
    );
    const images = google
      ? [
          {
            id: "gemini-3.1-flash-image",
            label: "Nano Banana 2",
            vendor: "google",
            edits: true,
          },
        ]
      : [];
    const catalogue = google?.isDefault
      ? providerCatalogue(
          "google",
          {
            id: "gemini-3.8-flash",
            label: "Gemini 3.8 Flash",
            vendor: "google",
          },
          images,
        )
      : providerCatalogue(
          "claude",
          {
            id: "claude-opus-5-5",
            label: "Claude Opus 5.5",
            vendor: "anthropic",
          },
          images,
        );
    return json(200, GetModelCatalogueResponse.parse(catalogue));
  }
  if (path === `${ORG}/ai-connection` && method === "GET")
    return json(200, GetAiConnectionResponse.parse(orgConnection));
  if (path === `${ORG}/ai-connection` && method === "PUT") {
    // As the server answers: the default changes in place, on its provider's id.
    const input = ReplaceAiConnectionBody.parse(body);
    orgConnection = {
      ...orgConnection,
      provider: input.provider,
      login: input.login,
      model: input.model ?? null,
      endpointHost: input.baseUrl ? new URL(input.baseUrl).host : null,
      ready: true,
    };
    if (orgList) {
      const replaced = entry(input.provider, {
        login: input.login,
        model: input.model ?? null,
        isDefault: true,
      });
      const at = orgList.findIndex((one) => one.provider === input.provider);
      if (at >= 0) orgList.splice(at, 1, replaced);
      else orgList.push(replaced);
      for (const one of orgList) one.isDefault = one.id === input.provider;
    }
    return json(200, ReplaceAiConnectionResponse.parse(orgConnection));
  }
  if (path === `${ORG}/people/me/ai-connection` && method === "GET") {
    if (personalDelay > 0)
      await new Promise((done) => setTimeout(done, personalDelay));
    return personal
      ? json(200, GetPersonalAiConnectionResponse.parse(personal))
      : notFound();
  }
  const listOf = (scope: "org" | "personal") =>
    scope === "org" ? orgList : personalList;
  for (const [scope, base] of [
    ["org", `${ORG}/ai-connections`],
    ["personal", `${ORG}/people/me/ai-connections`],
  ] as const) {
    const list = listOf(scope);
    if (path === base && method === "GET")
      return list
        ? json(
            200,
            ListAiConnectionsResponse.parse({
              connections: list,
              nextCursor: null,
              signIns: scope === "org" ? orgSignIns : personalSignIns,
            }),
          )
        : notFound();
    if (path === base && method === "POST") {
      const input = ConnectAiConnectionBody.parse(body);
      if (connectRefusal)
        return new NativeResponse(
          JSON.stringify({
            type: "https://open.bot/errors/ai-connection-refused",
            title: "OpenBot couldn't use that connection.",
            status: 422,
            detail: connectRefusal,
            code: "AI_CONNECTION_ENGINE_NOT_READY",
            category: "validation",
            retryable: false,
          }),
          {
            status: 422,
            headers: { "content-type": "application/problem+json" },
          },
        );
      // As the server answers: a provider already connected keeps its id and whether it is the default.
      const added = entry(input.provider, {
        login: input.login,
        isDefault:
          list?.find((one) => one.provider === input.provider)?.isDefault ??
          (list ?? []).length === 0,
      });
      // One per provider: connecting one already there replaces it.
      if (list) {
        const at = list.findIndex((one) => one.provider === input.provider);
        if (at >= 0) list.splice(at, 1, added);
        else list.push(added);
      }
      return json(201, ConnectAiConnectionResponse.parse(added));
    }
    const makeDefault = new RegExp(`^${base}/([^/]+)/make-default$`).exec(path);
    if (makeDefault && method === "POST" && list) {
      const id = decodeURIComponent(makeDefault[1] ?? "");
      if (stopsBeforeMakeDefault) {
        const stopping = list.find((connection) => connection.id === id);
        if (stopping)
          Object.assign(stopping, {
            ready: false,
            problem: stopsBeforeMakeDefault,
          });
        return new NativeResponse(
          JSON.stringify({
            type: "https://open.bot/errors/conflict",
            title: "Conflict.",
            status: 409,
            detail: "That connection can't run now.",
            code: "AI_CONNECTION_NOT_READY",
          }),
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      for (const connection of list)
        connection.isDefault = connection.id === id;
      const made = list.find((connection) => connection.id === id);
      return json(200, MakeAiConnectionDefaultResponse.parse(made));
    }
    const one = new RegExp(`^${base}/([^/]+)$`).exec(path);
    if (one && method === "DELETE" && list) {
      const id = decodeURIComponent(one[1] ?? "");
      const at = list.findIndex((connection) => connection.id === id);
      if (at >= 0) list.splice(at, 1);
      return new NativeResponse(null, { status: 204 });
    }
  }
  /*
   * The server's sign-ins, the organization's (startAiSignIn) and a person's own
   * (startPersonalAiSignIn), as the spec has them: a Claude plan finishes with the code its page
   * shows, every other with reads until it is approved, which here is the first read.
   */
  for (const [scope, base] of [
    ["org", `${ORG}/ai-connection-sign-ins`],
    ["personal", `${ORG}/people/me/ai-connection/sign-ins`],
  ] as const) {
    if (path === base && method === "POST") {
      const input =
        scope === "org"
          ? StartAiSignInBody.parse(body)
          : StartPersonalAiSignInBody.parse(body);
      signIn = { id: `sign-in-${calls.length}`, provider: input.provider };
      const claude = input.provider === "anthropic";
      const started = {
        id: signIn.id,
        provider: input.provider,
        url: claude
          ? "https://claude.com/cai/oauth/authorize?state=example"
          : "https://example.com/device",
        userCode: claude ? null : "ABCD-1234",
        expiresAt: "2026-11-23T10:00:00.000Z",
        interval: 1,
        finish: claude ? "code" : "poll",
      };
      return json(
        201,
        scope === "org"
          ? StartAiSignInResponse.parse(started)
          : StartPersonalAiSignInResponse.parse(started),
      );
    }
    const read = new RegExp(`^${base}/([^/]+)(/code)?$`).exec(path);
    if (read && signIn && read[1] === signIn.id) {
      if (read[2] && method === "POST")
        scope === "org"
          ? FinishAiSignInBody.parse(body)
          : FinishPersonalAiSignInBody.parse(body);
      else if (read[2] || method !== "GET") return notFound();
      const approved = {
        id: signIn.id,
        provider: signIn.provider,
        status: "approved",
        detail: null,
        interval: 1,
      };
      return json(
        200,
        scope === "org"
          ? GetAiSignInResponse.parse(approved)
          : GetPersonalAiSignInResponse.parse(approved),
      );
    }
  }
  return notFound();
}

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  orgConnection = ORG_CONNECTION;
  orgList = null;
  orgSignIns = [];
  personalList = null;
  personal = null;
  stopsBeforeMakeDefault = null;
  personalDelay = 0;
  personalSignIns = ["openai", "anthropic"];
  connectRefusal = null;
  signIn = null;
  global.fetch = Object.assign(fakeFetch, {
    preconnect: originalFetch.preconnect,
  }) as typeof fetch;
  window.open = (() => null) as typeof window.open;
  window.history.replaceState(null, "", "/settings/providers");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** The AI providers screens at `path`, as Settings routes them. */
function renderAt(path: string) {
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/settings/providers",
    component: ProvidersSettingsPage,
  });
  const connect = createRoute({
    getParentRoute: () => root,
    path: "/settings/providers/new",
    validateSearch: providerSearch,
    component: function Connect() {
      return <ConnectProviderPage scope={scopeOf(connect.useSearch())} />;
    },
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/settings/providers/$provider",
    validateSearch: providerSearch,
    component: function One() {
      const { provider } = one.useParams();
      // The test's own router isn't the app's registered one: read the search as the app's does.
      const search = providerSearch(one.useSearch() as Record<string, unknown>);
      return (
        <ProviderPage
          connected={search.connected}
          id={provider}
          scope={scopeOf(search)}
        />
      );
    },
  });
  const change = createRoute({
    getParentRoute: () => root,
    path: "/settings/providers/$provider/change",
    validateSearch: providerSearch,
    component: function Change() {
      const { provider } = change.useParams();
      return (
        <ChangeProviderPage id={provider} scope={scopeOf(change.useSearch())} />
      );
    },
  });
  // Admin → AI providers' section for the organization's AI, in the admin's paths as its route has it.
  const admin = createRoute({
    getParentRoute: () => root,
    path: "/admin/providers",
    component: function Admin() {
      return (
        <ProviderPathsContext.Provider value={providerPaths("admin")}>
          <ProviderSection />
        </ProviderPathsContext.Provider>
      );
    },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([list, connect, one, change, admin]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const writes = () => calls.filter((call) => call.method !== "GET");
const at = (router: ReturnType<typeof renderAt>["router"]) =>
  `${router.state.location.pathname}${router.state.location.searchStr}`;

/**
 * Press a provider page's Disconnect and confirm it in the dialog that asks first. Nothing is sent
 * until the dialog's Disconnect is pressed.
 */
async function disconnectConfirmed(
  view: ReturnType<typeof renderAt>["view"],
  user: ReturnType<typeof userEvent.setup>,
) {
  const before = writes().length;
  await user.click(view.getByRole("button", { name: "Disconnect" }));
  const asked = await view.findByRole("dialog");
  expect(writes()).toHaveLength(before);
  await user.click(within(asked).getByRole("button", { name: "Disconnect" }));
}

test("404 for the list draws today's single row, for the organization", async () => {
  const { view } = renderAt("/settings/providers");
  // Titled by the connection's name, as the list titles it: a Claude plan.
  await view.findByText("Claude plan");
  expect(view.queryByText("Connect another AI")).toBeNull();
  expect(calls.some((call) => call.path === `${ORG}/ai-connections`)).toBe(
    true,
  );
});

test("404 for the list draws today's single row, for a person's own AI", async () => {
  personal = PERSONAL;
  const { view } = renderAt("/settings/providers");
  await view.findByText("Your AI");
  expect((await view.findAllByText("Claude plan")).length).toBeGreaterThan(0);
  expect(view.queryByText("Connect another AI")).toBeNull();
  expect(view.queryByText("Connect your AI")).toBeNull();
});

test("one connection: one row, no Default tag, and Connect another AI", async () => {
  orgList = [entry("anthropic", { isDefault: true })];
  const { view } = renderAt("/settings/providers");
  await view.findByText("Claude plan");
  const add = view.getByRole("link", { name: /Connect another AI/ });
  expect(add.getAttribute("href")).toBe("/settings/providers/new");
  expect(view.queryByText("Default")).toBeNull();
});

test("each row is a link to its provider's page, a person's own named as theirs", async () => {
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  personal = PERSONAL;
  personalList = [entry("anthropic", { isDefault: true })];
  const { view } = renderAt("/settings/providers");
  await view.findByText("Organization's AI");
  await view.findByRole("link", { name: /OpenAI API key/ });
  const hrefs = view
    .getAllByRole("link", { name: /Claude plan|OpenAI API key/ })
    .map((link) => link.getAttribute("href"));
  expect(hrefs.sort()).toEqual([
    "/settings/providers/anthropic",
    "/settings/providers/anthropic?owner=personal",
    "/settings/providers/openai",
  ]);
  // No dialog anywhere on these screens.
  expect(view.queryByRole("dialog")).toBeNull();
});

test("a conversation's Reconnect leads to the same pages", () => {
  expect(reconnectPath("openai")).toBe("/settings/providers/openai");
  expect(reconnectPath("anthropic", "personal")).toBe(
    "/settings/providers/anthropic?owner=personal",
  );
  expect(reconnectPath("anthropic", "organization")).toBe(
    "/settings/providers/anthropic",
  );
});

test("two connections: the default is tagged, and Make default on the other's page sends makeAiConnectionDefault", async () => {
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("openai", { connectedAt: "2026-11-21T09:00:00.000Z" }),
  ];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers");
  const claude = await view.findByRole("link", { name: /Claude plan/ });
  expect(within(claude).getByText("Default")).toBeDefined();
  await user.click(view.getByRole("link", { name: /OpenAI API key/ }));
  await view.findByRole("heading", { name: "OpenAI API key" });
  expect(at(router)).toBe("/settings/providers/openai");
  await user.click(view.getByRole("button", { name: "Make default" }));
  await waitFor(() =>
    expect(writes()).toEqual([
      { method: "POST", path: `${ORG}/ai-connections/openai/make-default` },
    ]),
  );
});

test("a refused Make default reads the list again, so the page shows the connection stopped", async () => {
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  stopsBeforeMakeDefault = {
    code: "key-refused",
    detail: "OpenAI refused the key.",
  };
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai");
  await user.click(await view.findByRole("button", { name: "Make default" }));
  expect(await view.findByText("OpenAI refused the key.")).toBeDefined();
  // Stopped now: its Default row offers the fix in its place, never a dead end.
  const fix = await view.findByRole("link", { name: "Replace key" });
  expect(fix.getAttribute("href")).toBe("/settings/providers/openai/change");
  expect(view.queryByRole("button", { name: "Make default" })).toBeNull();
});

test("disconnecting the default asks on its page which takes over, and sends make-default before the remove", async () => {
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("openai"),
    entry("google", { login: "endpoint", model: "gemini-3.8-flash" }),
  ];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/anthropic");
  await view.findByText(
    "It's the default AI. Choose which one Bots use when nobody picked a model.",
  );
  const google = view.getByRole("radio", { name: /Google Gemini API key/ });
  // In the app's colours, as the Bot's default-model choice draws its radios, not the browser's blue.
  expect(google.className).toContain("accent-foreground");
  await user.click(google);
  await disconnectConfirmed(view, user);
  await waitFor(() =>
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST ${ORG}/ai-connections/google/make-default`,
      `DELETE ${ORG}/ai-connections/anthropic`,
    ]),
  );
  await waitFor(() => expect(at(router)).toBe("/settings/providers"));
});

test("connections with no default: the notice shows and a ready connection's page offers Make default", async () => {
  orgList = [entry("openai")];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers");
  await view.findByText("No default AI. Choose one so Bots can start work.");
  await user.click(view.getByRole("link", { name: /OpenAI API key/ }));
  const make = await view.findByRole("button", { name: "Make default" });
  expect((make as HTMLButtonElement).disabled).toBe(false);
});

/*
 * Reported on 1.2.18 (Mark): "Fix it before making it the default" with no way to fix it there. A
 * connection that can't run offers its own fix in the Default row, for every way in: a sign-in
 * signs in again, a key is replaced.
 */
test("a stopped connection shows its sentence, and its Default row offers the fix in place of Make default", async () => {
  const sentence = "Your Google sign-in ended. Sign in again to use it.";
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("google", {
      login: "oauth",
      model: "gemini-3.8-flash",
      ready: false,
      problem: { code: "sign-in-ended", detail: sentence },
    }),
  ];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers");
  await view.findByText(sentence);
  await user.click(view.getByRole("link", { name: /Google sign-in/ }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(sentence);
  // Asking the provider again doesn't clear a sign-in that ended.
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(view.queryByRole("button", { name: "Make default" })).toBeNull();
  await user.click(view.getByRole("link", { name: "Sign in again" }));
  expect(
    await view.findByRole("heading", { name: /^Reconnect/ }),
  ).toBeDefined();
});

test("Connect another AI is a page: it marks connected providers and posts connectAiConnection, not replace", async () => {
  orgList = [entry("anthropic", { isDefault: true })];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers");
  await user.click(
    await view.findByRole("link", { name: /Connect another AI/ }),
  );
  await view.findByRole("heading", { name: "Connect another AI" });
  expect(at(router)).toBe("/settings/providers/new");
  const anthropic = view.getByRole("button", { name: /Anthropic/ });
  expect(
    within(anthropic).getByRole("img", { name: "Connected" }),
  ).toBeDefined();
  expect(
    within(anthropic).getByText("Signed in with your Claude plan."),
  ).toBeDefined();
  // One connection: nothing to tell apart, so no Default.
  expect(within(anthropic).queryByText("Default")).toBeNull();
  await user.click(view.getByRole("button", { name: /^OpenAI/ }));
  await user.type(view.getByLabelText(/API key/), "sk-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  await waitFor(() =>
    expect(writes()).toEqual([
      {
        method: "POST",
        path: `${ORG}/ai-connections`,
        body: { provider: "openai", login: "api-key", apiKey: "sk-example" },
      },
    ]),
  );
  /*
   * Then back to the list, still on Connect another AI, with OpenAI checked: never the new
   * connection's own page, which read as a detour after adding one.
   */
  const openai = await view.findByRole("button", { name: /^OpenAI/ });
  await waitFor(() =>
    expect(
      within(openai).getByRole("img", { name: "Connected" }),
    ).toBeDefined(),
  );
  expect(at(router)).toBe("/settings/providers/new");
  expect(within(openai).getByText("Uses your OpenAI API key.")).toBeDefined();
  expect(view.getByRole("status").textContent).toBe("OpenAI is connected.");
  // Nothing to cancel now: Done goes back to AI providers, where it is listed.
  expect(view.queryByRole("button", { name: "Cancel" })).toBeNull();
  await user.click(view.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(at(router)).toBe("/settings/providers"));
  expect(await view.findByRole("link", { name: /^OpenAI/ })).toBeDefined();
});

test("Connect another AI goes back to its list after each one, so a second connects from there", async () => {
  orgList = [];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/new");
  await view.findByRole("heading", { name: "Connect an AI" });
  await user.click(await view.findByRole("button", { name: /^OpenAI/ }));
  await user.type(view.getByLabelText(/API key/), "sk-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  // The first is connected: the page now connects another, with OpenAI checked in its list.
  await view.findByRole("heading", { name: "Connect another AI" });
  const openai = view.getByRole("button", { name: /^OpenAI/ });
  expect(within(openai).getByRole("img", { name: "Connected" })).toBeDefined();
  await user.click(view.getByRole("button", { name: /^Anthropic/ }));
  await user.type(view.getByLabelText(/API key/), "sk-ant-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  const anthropic = await view.findByRole("button", { name: /^Anthropic/ });
  await waitFor(() =>
    expect(
      within(anthropic).getByRole("img", { name: "Connected" }),
    ).toBeDefined(),
  );
  expect(view.getAllByRole("img", { name: "Connected" })).toHaveLength(2);
  // The first stays the default, and says so now that there are two.
  expect(
    within(view.getByRole("button", { name: /^OpenAI/ })).getByText("Default"),
  ).toBeDefined();
  expect(view.getByRole("status").textContent).toBe("Anthropic is connected.");
  expect(at(router)).toBe("/settings/providers/new");
  expect(writes().map((call) => call.path)).toEqual([
    `${ORG}/ai-connections`,
    `${ORG}/ai-connections`,
  ]);
});

test("Connect another AI tags the default among several, and a stopped one offers Reconnect on its own way in", async () => {
  const sentence = "Google refuses this key. Connect it with another.";
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("google", {
      login: "endpoint",
      ready: false,
      problem: { code: "key-refused", detail: sentence },
    }),
  ];
  orgSignIns = ["anthropic", "google"];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/new");
  const anthropic = await view.findByRole("button", { name: /Anthropic/ });
  expect(within(anthropic).getByText("Default")).toBeDefined();
  expect(
    within(anthropic).getByRole("img", { name: "Connected" }),
  ).toBeDefined();
  const google = view.getByRole("button", { name: /Google/ });
  expect(within(google).getByText(sentence)).toBeDefined();
  expect(within(google).getByText("Reconnect")).toBeDefined();
  expect(within(google).queryByRole("img", { name: "Connected" })).toBeNull();
  expect(within(google).queryByText("Default")).toBeNull();
  await user.click(google);
  // Its own way in, a key, not the provider's first (its sign-in, which the server offers here).
  expect(await view.findByLabelText(/API key/)).toBeDefined();
  expect(
    view.queryByRole("button", { name: /Sign in with Google/ }),
  ).toBeNull();
});

test("a provider missing from signIns offers only its key", async () => {
  orgList = [entry("openai", { isDefault: true })];
  orgSignIns = [];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/new");
  await user.click(await view.findByRole("button", { name: /Anthropic/ }));
  expect(view.queryByText("Sign in with my plan")).toBeNull();
  expect(view.getByLabelText(/API key/)).toBeDefined();
});

test("the organization's list signs in through startAiSignIn when signIns names the provider", async () => {
  orgList = [entry("openai", { isDefault: true })];
  orgSignIns = ["anthropic"];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/new");
  await user.click(await view.findByRole("button", { name: /Anthropic/ }));
  await user.click(
    view.getByRole("button", { name: /Sign in with Anthropic/ }),
  );
  await waitFor(() =>
    expect(writes()[0]?.path).toBe(`${ORG}/ai-connection-sign-ins`),
  );
  expect(
    calls.some((call) => call.path.includes("/people/me/ai-connection/")),
  ).toBe(false);
});

/*
 * Reported on 1.2.1: a Claude plan's sign-in showed "Signed in to Anthropic." with Connect below it,
 * and nothing was saved until Connect was pressed, so leaving the page after the tick lost the
 * sign-in. A sign-in that succeeds now connects at once, with the call Connect makes, and the list
 * comes back with it checked: for every provider the server signs in to, in a person's own list and
 * the organization's.
 */
const SIGN_INS: {
  provider: AiConnectionProvider;
  row: RegExp;
  button: string;
  /** What the person pastes, where the provider's page hands them something to paste. */
  paste?: string;
  sent: Record<string, unknown>;
}[] = [
  {
    provider: "anthropic",
    row: /^Anthropic/,
    button: "Sign in with Anthropic",
    paste: "claude-code#example",
    sent: { provider: "anthropic", login: "plan" },
  },
  {
    provider: "openai",
    row: /^OpenAI/,
    button: "Sign in with ChatGPT",
    sent: { provider: "openai", login: "plan" },
  },
  {
    provider: "xai",
    row: /^Grok/,
    button: "Sign in with Grok",
    sent: { provider: "xai", login: "oauth" },
  },
];

for (const scope of ["organization", "personal"] as const)
  for (const signingIn of SIGN_INS)
    test(`Connect another AI connects ${signingIn.provider} as soon as its sign-in succeeds, with nothing else pressed, in the ${scope}'s list`, async () => {
      const list = [entry("google", { login: "endpoint", isDefault: true })];
      const signIns = SIGN_INS.map((one) => one.provider);
      if (scope === "personal") {
        personal = PERSONAL;
        personalList = list;
        personalSignIns = signIns;
      } else {
        orgList = list;
        orgSignIns = signIns;
      }
      const base =
        scope === "personal"
          ? `${ORG}/people/me/ai-connections`
          : `${ORG}/ai-connections`;
      const user = userEvent.setup({ document });
      const { view, router } = renderAt(
        scope === "personal"
          ? "/settings/providers/new?owner=personal"
          : "/settings/providers/new",
      );
      await user.click(
        await view.findByRole("button", { name: signingIn.row }),
      );
      await user.click(view.getByRole("button", { name: signingIn.button }));
      if (signingIn.paste) {
        await user.type(
          await view.findByLabelText("Code from your browser"),
          signingIn.paste,
        );
        await user.click(view.getByRole("button", { name: "Finish" }));
      }
      // Connect is never pressed: the sign-in itself connects it, and the list comes back with it.
      await waitFor(
        () =>
          expect(
            within(view.getByRole("button", { name: signingIn.row })).getByRole(
              "img",
              { name: "Connected" },
            ),
          ).toBeDefined(),
        { timeout: 8_000 },
      );
      const connects = writes().filter((call) => call.path === base);
      expect(connects).toHaveLength(1);
      expect(connects[0]?.body).toMatchObject(signingIn.sent);
      expect(view.getAllByRole("img", { name: "Connected" })).toHaveLength(2);
      expect(view.getByRole("status").textContent).toContain("is connected.");
      expect(at(router)).toBe(
        scope === "personal"
          ? "/settings/providers/new?owner=personal"
          : "/settings/providers/new",
      );
    }, 15_000);

test("a connect refused after a sign-in succeeded says why on the page, and Connect tries it again", async () => {
  orgList = [entry("openai", { isDefault: true })];
  orgSignIns = ["anthropic"];
  connectRefusal = "Claude hasn't started yet. Try again in a moment.";
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/new");
  await user.click(await view.findByRole("button", { name: /^Anthropic/ }));
  await user.click(
    view.getByRole("button", { name: "Sign in with Anthropic" }),
  );
  await user.type(
    await view.findByLabelText("Code from your browser"),
    "claude-code#example",
  );
  await user.click(view.getByRole("button", { name: "Finish" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(connectRefusal);
  expect(view.getByText("Signed in to Anthropic.")).toBeDefined();
  const connects = () =>
    writes().filter((call) => call.path === `${ORG}/ai-connections`);
  expect(connects()).toHaveLength(1);
  // The refusal passes, and Connect makes the same call again.
  connectRefusal = null;
  await user.click(view.getByRole("button", { name: "Connect" }));
  const anthropic = await view.findByRole("button", { name: /^Anthropic/ });
  await waitFor(() =>
    expect(
      within(anthropic).getByRole("img", { name: "Connected" }),
    ).toBeDefined(),
  );
  expect(connects()).toHaveLength(2);
  expect(connects()[1]?.body).toEqual({ provider: "anthropic", login: "plan" });
});

test("every provider connected hides Connect another AI", async () => {
  orgList = (
    [
      "openai",
      "anthropic",
      "google",
      "xai",
      "openrouter",
      "openai-compatible",
      "litellm",
      "trustedrouter",
      "privatemode",
      "bedrock",
    ] as const
  ).map((provider, index) =>
    entry(provider, {
      isDefault: index === 0,
      login:
        provider === "openai" || provider === "anthropic"
          ? "api-key"
          : "endpoint",
      endpointHost: provider === "openai-compatible" ? "llm.example.com" : null,
    }),
  );
  const { view } = renderAt("/settings/providers");
  await view.findByText("llm.example.com");
  expect(view.queryByText("Connect another AI")).toBeNull();
});

test("a person's own connection's page posts to their own connections", async () => {
  personal = PERSONAL;
  personalList = [entry("anthropic", { isDefault: true }), entry("openai")];
  orgList = [entry("openai", { isDefault: true })];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai?owner=personal");
  await user.click(await view.findByRole("button", { name: "Make default" }));
  await waitFor(() =>
    expect(writes()).toEqual([
      {
        method: "POST",
        path: `${ORG}/people/me/ai-connections/openai/make-default`,
      },
    ]),
  );
});

test("a stopped sign-in leads with Sign in again, a page that opens its provider ready to sign in", async () => {
  orgSignIns = ["xai"];
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("xai", {
      login: "oauth",
      model: "grok-4.7",
      ready: false,
      problem: { code: "sign-in-ended", detail: "Your xAI sign-in ended." },
    }),
  ];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/xai");
  // Its Change row, and the fix beside Make default: both open the same page.
  const [again] = await view.findAllByRole("link", { name: /Sign in again/ });
  await user.click(again);
  expect(
    await view.findByRole("heading", { name: "Reconnect Grok sign-in" }),
  ).toBeDefined();
  expect(at(router)).toBe("/settings/providers/xai/change");
  expect(view.getByRole("button", { name: "Sign in with Grok" })).toBeDefined();
});

/** The server's words for a Google sign-in OpenBot no longer offers (problem `sign-in-retired`). */
const GOOGLE_RETIRED = {
  code: "sign-in-retired",
  detail:
    "Google sign-in for Gemini has ended. Add a Gemini API key in Settings under AI providers to keep using Gemini.",
};

/*
 * Gemini takes an API key only. A Google sign-in saved before that is still listed, never hidden:
 * its page says the sign-in ended, and its one button opens Google Gemini's API key, which saves
 * on the same connection (its id stays `google`), so every Bot that used it runs on the key.
 */
for (const isDefault of [false, true]) {
  test(`a retired Google sign-in ${isDefault ? "in use as the default" : "beside the default"} says so, and its one button saves a Gemini API key on the same connection`, async () => {
    // An older server may still name Google among its sign-ins: Google is offered its key alone.
    orgSignIns = ["google", "xai"];
    orgList = [
      entry("anthropic", { isDefault: !isDefault }),
      entry("google", {
        login: "oauth",
        model: "gemini-3.1-pro-preview",
        isDefault,
        ready: false,
        problem: GOOGLE_RETIRED,
      }),
    ];
    if (isDefault)
      orgConnection = {
        ...ORG_CONNECTION,
        provider: "google",
        login: "oauth",
        model: "gemini-3.1-pro-preview",
        ready: false,
      };
    const user = userEvent.setup({ document });
    const { view, router } = renderAt("/settings/providers");
    // Listed, with the server's words.
    await view.findByText(GOOGLE_RETIRED.detail);
    await user.click(view.getByRole("link", { name: /Google sign-in/ }));

    // Its page: the notice and its one button, and no way to sign in to Google again.
    const notice = await view.findByRole("alert");
    expect(
      within(notice).getByText("Google sign-in for Gemini has ended"),
    ).toBeDefined();
    expect(
      within(notice).getByText(
        "Add a Gemini API key to keep your Bots running on Gemini.",
      ),
    ).toBeDefined();
    expect(view.queryByRole("link", { name: /Sign in again/ })).toBeNull();
    await user.click(
      within(notice).getByRole("link", { name: "Add a Gemini API key" }),
    );

    // One press: Google Gemini's API key, prefilled to Google, with no sign-in offered.
    expect(
      await view.findByRole("heading", { name: "Add a Gemini API key" }),
    ).toBeDefined();
    expect(at(router)).toBe("/settings/providers/google/change");
    expect(view.queryByRole("tab", { name: "Sign in" })).toBeNull();
    expect(view.queryByRole("button", { name: /Sign in with/ })).toBeNull();
    await user.type(
      view.getByLabelText("Google Gemini API key"),
      "synthetic-gemini-key",
    );
    await user.click(view.getByRole("button", { name: "Connect" }));

    await waitFor(() =>
      expect(writes()).toEqual([
        {
          method: isDefault ? "PUT" : "POST",
          path: isDefault ? `${ORG}/ai-connection` : `${ORG}/ai-connections`,
          body: {
            provider: "google",
            login: "endpoint",
            apiKey: "synthetic-gemini-key",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
            model: "gemini-3.8-flash",
          },
        },
      ]),
    );
    // The same connection, now the key, and running.
    await waitFor(() =>
      expect(at(router)).toMatch(/^\/settings\/providers\/google\?connected=/),
    );
    expect(
      await view.findByRole("heading", { name: "Google Gemini API key" }),
    ).toBeDefined();
    // A ready connection now reads the Images row. Wait for the model the
    // catalogue offers before checking that the whole page is clear of errors.
    await view.findByText(/Nano Banana 2/);
    // No notice, judged once the page's reads have settled, a retry's wait included: a read that
    // fails draws its notice only after its retry, so an earlier look proves nothing.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(view.queryByRole("alert")).toBeNull();
    expect(
      orgList?.map(({ id, login, ready }) => ({ id, login, ready })),
    ).toEqual(
      expect.arrayContaining([
        { id: "google", login: "endpoint", ready: true },
      ]),
    );
  });
}

/** The server's words for a connection whose provider OpenBot no longer offers (`provider-retired`). */
const PROVIDER_RETIRED = {
  code: "provider-retired",
  detail:
    "OpenBot no longer offers this AI provider. Remove it and connect another AI.",
};

/** A connection saved for a provider this app doesn't know, as the server lists it once retired. */
function retiredEntry(overrides: Partial<AiConnectionEntry> = {}) {
  return entry("openai", {
    id: "retired-ai",
    provider: "retired-ai",
    login: "endpoint",
    model: "retired-model",
    endpointHost: null,
    ready: false,
    problem: PROVIDER_RETIRED,
    ...overrides,
  });
}

/*
 * A connection saved for a provider OpenBot no longer offers is still listed, so it can be removed.
 * Nothing on it fixes it: its page says the server's words and leads to connecting another AI and
 * to Disconnect, never to signing in again, a new key or Make default.
 */
for (const isDefault of [false, true]) {
  test(`a retired provider ${isDefault ? "that is the default" : "beside the default"} is listed stopped by its id, and its page offers Connect another AI and Disconnect`, async () => {
    orgList = [
      entry("anthropic", { isDefault: !isDefault }),
      retiredEntry({ isDefault }),
    ];
    const user = userEvent.setup({ document });
    const { view, router } = renderAt("/settings/providers");
    // Listed by the id it was saved with, stopped, with the server's words.
    const row = await view.findByRole("link", { name: /retired-ai/ });
    expect(within(row).getByText(PROVIDER_RETIRED.detail)).toBeDefined();
    expect(
      view.getByRole("link", { name: /Connect another AI/ }),
    ).toBeDefined();
    await user.click(row);

    const notice = await view.findByRole("alert");
    expect(within(notice).getByText(PROVIDER_RETIRED.detail)).toBeDefined();
    expect(
      view.queryByRole("link", { name: /Replace key|Sign in again/ }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: "Make default" })).toBeNull();
    // The organization's default changes in place to another AI; any other connects one beside it.
    const another = within(notice).getByRole("link", {
      name: "Connect another AI",
    });
    expect(another.getAttribute("href")).toBe(
      isDefault
        ? "/settings/providers/retired-ai/change"
        : "/settings/providers/new",
    );

    await disconnectConfirmed(view, user);
    await waitFor(() =>
      expect(writes()).toEqual([
        { method: "DELETE", path: `${ORG}/ai-connections/retired-ai` },
      ]),
    );
    await waitFor(() => expect(at(router)).toBe("/settings/providers"));
    expect(view.queryByText(/retired-ai/)).toBeNull();
  });
}

test("the organization's retired default is changed in place to another AI, which every Bot then runs on", async () => {
  orgList = [retiredEntry({ isDefault: true }), entry("anthropic")];
  orgConnection = {
    ...ORG_CONNECTION,
    provider: "retired-ai",
    login: "endpoint",
    model: "retired-model",
    ready: false,
  };
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/retired-ai");
  const notice = await view.findByRole("alert");
  await user.click(
    within(notice).getByRole("link", { name: "Connect another AI" }),
  );
  await view.findByRole("heading", { name: "Change AI connection" });
  expect(at(router)).toBe("/settings/providers/retired-ai/change");
  // Every provider OpenBot offers, to pick from: nothing is preset to the retired one.
  const providers = view.getByRole("group", { name: "AI provider" });
  await user.click(within(providers).getByText("OpenAI"));
  await user.type(view.getByLabelText(/API key/), "sk-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  await waitFor(() =>
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: `${ORG}/ai-connection`,
        body: { provider: "openai", login: "api-key", apiKey: "sk-example" },
      },
    ]),
  );
});

test("a retired provider's Change page offers no way back to it, only Connect another AI", async () => {
  orgList = [entry("anthropic", { isDefault: true }), retiredEntry()];
  const { view } = renderAt("/settings/providers/retired-ai/change");
  expect(await view.findByText(PROVIDER_RETIRED.detail)).toBeDefined();
  expect(
    view.getByRole("link", { name: "Connect another AI" }).getAttribute("href"),
  ).toBe("/settings/providers/new");
  expect(view.queryByRole("button", { name: "Connect" })).toBeNull();
  expect(writes()).toEqual([]);
});

/** The organization's Claude plan where several people use OpenBot, as the server lists it. */
const PERSONAL_PLAN_PROBLEM = {
  code: "personal-plan",
  detail:
    "A Claude plan is one person's sign-in, so it only runs Bots for the person who signed in. Connect an API key so Bots work for everyone.",
};

/*
 * A Claude or ChatGPT plan is one person's sign-in, so where several people use OpenBot it runs only
 * the Bots of the person who signed in. The list says so at the top and leads to an API key; the
 * plan's own page fixes it with the provider's key, never by signing in to the plan again.
 */
test("a plan that runs only for the person who signed in: a notice leads to an API key, and its page changes it to Anthropic's key in place", async () => {
  // The server no longer offers a plan sign-in for the organization.
  orgSignIns = ["xai"];
  orgList = [
    entry("anthropic", {
      isDefault: true,
      ready: false,
      problem: PERSONAL_PLAN_PROBLEM,
    }),
  ];
  orgConnection = { ...ORG_CONNECTION, ready: false };
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers");
  const connectKey = await view.findByRole("link", {
    name: "Connect an API key",
  });
  expect(connectKey.closest("[role=status]")).not.toBeNull();
  expect(connectKey.getAttribute("href")).toBe("/settings/providers/new");

  await user.click(view.getByRole("link", { name: /Claude plan/ }));
  const notice = await view.findByRole("alert");
  expect(
    view.queryByRole("link", { name: /Sign in again|Replace key/ }),
  ).toBeNull();
  expect(view.queryByRole("button", { name: "Make default" })).toBeNull();
  await user.click(
    within(notice).getByRole("link", { name: "Connect an API key" }),
  );
  await view.findByRole("heading", { name: "Connect an API key" });
  expect(at(router)).toBe("/settings/providers/anthropic/change");
  // Anthropic's key, and no plan to sign in to.
  expect(view.queryByRole("tab", { name: "Sign in with my plan" })).toBeNull();
  await user.type(view.getByLabelText(/API key/), "sk-ant-api03-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  await waitFor(() =>
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: `${ORG}/ai-connection`,
        body: {
          provider: "anthropic",
          login: "api-key",
          apiKey: "sk-ant-api03-example",
        },
      },
    ]),
  );
});

test("on OpenBot Cloud an admin is never offered their own Claude plan as the organization's AI", async () => {
  // The admin's own Claude plan, working; the organization's AI an OpenAI key.
  personal = PERSONAL;
  orgConnection = {
    ...ORG_CONNECTION,
    provider: "openai",
    login: "api-key",
    keySet: true,
  };
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers");
  await view.findByRole("heading", { name: "Organization's AI" });
  await user.click(await view.findByRole("button", { name: /^OpenAI/ }));
  const dialog = await view.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: /^Change$/ }));
  await within(dialog).findByRole("button", { name: /^Anthropic/ });
  expect(
    within(dialog).queryByRole("button", { name: /for everyone/ }),
  ).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: /^Anthropic/ }));
  expect(
    within(dialog).queryByRole("tab", { name: "Sign in with my plan" }),
  ).toBeNull();
  expect(within(dialog).getByLabelText(/API key/)).toBeDefined();
});

test("on OpenBot Cloud an admin is never offered their own Grok account as the organization's AI", async () => {
  // The admin's own Grok sign-in, working; the organization's AI an OpenAI key.
  personal = {
    ...PERSONAL,
    connection: {
      ...ORG_CONNECTION,
      provider: "xai",
      login: "oauth",
      model: "grok-4.7",
      editable: true,
    },
    signIns: ["xai"],
  };
  orgConnection = {
    ...ORG_CONNECTION,
    provider: "openai",
    login: "api-key",
    keySet: true,
  };
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers");
  await view.findByRole("heading", { name: "Organization's AI" });
  await user.click(await view.findByRole("button", { name: /^OpenAI/ }));
  const dialog = await view.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: /^Change$/ }));
  await within(dialog).findByRole("button", { name: /^Grok/ });
  expect(
    within(dialog).queryByRole("button", { name: /for everyone/ }),
  ).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: /^Grok/ }));
  expect(
    within(dialog).queryByRole("button", { name: "Sign in with Grok" }),
  ).toBeNull();
  expect(within(dialog).getByLabelText(/API key/)).toBeDefined();
});

test("a plan the organization's API key already covers: no notice, and its row says everyone else's Bots use the key", async () => {
  const covered =
    "A Claude plan is one person's sign-in, so it only runs Bots for the person who signed in. Everyone else's Bots use your organization's API key.";
  orgList = [
    entry("anthropic", {
      isDefault: true,
      ready: false,
      problem: { code: "personal-plan", detail: covered },
    }),
    entry("openai", { login: "api-key", ready: true }),
  ];
  orgConnection = { ...ORG_CONNECTION, ready: false };
  const { view } = renderAt("/settings/providers");
  await view.findByText(covered);
  expect(view.queryByRole("link", { name: "Connect an API key" })).toBeNull();
});

test("a plan set where OpenBot runs, in a self-hosted team OpenBot: the notice says who sets a key, with no button", async () => {
  const fixed =
    "A Claude plan is one person's sign-in, so it can't run Bots for everyone. Whoever runs OpenBot has to set an API key instead.";
  orgList = [
    entry("anthropic", {
      isDefault: true,
      ready: false,
      problem: { code: "personal-plan", detail: fixed },
    }),
  ];
  orgConnection = {
    ...ORG_CONNECTION,
    ready: false,
    source: "environment",
    editable: false,
  };
  // Admin → AI providers, where an admin reads the organization's AI that OpenBot's settings set.
  const { view } = renderAt("/admin/providers");
  const notice = await view.findByText(fixed, {
    selector: "[data-personal-plan] *",
  });
  expect(notice.closest("[role=status]")).not.toBeNull();
  expect(view.queryByRole("link", { name: "Connect an API key" })).toBeNull();
});

test("a stopped key leads with Replace key, a page that opens its provider's key field", async () => {
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("openai", {
      ready: false,
      problem: { code: "key-refused", detail: "OpenAI refused the key." },
    }),
  ];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai");
  // Its Change row, and the fix beside Make default: both open the same page.
  const [replace] = await view.findAllByRole("link", { name: /Replace key/ });
  await user.click(replace);
  expect(
    await view.findByRole("heading", { name: "Reconnect OpenAI API key" }),
  ).toBeDefined();
  expect(view.getByLabelText(/API key/)).toBeDefined();
});

test("on OpenBot Cloud the organization's several connections are for whoever has none of their own", async () => {
  personal = PERSONAL;
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  const { view } = renderAt("/settings/providers");
  await view.findByRole("heading", { name: "Organization's AI" });
  // The reader may run on their own connections, never these: not "your Bots".
  expect(
    await view.findByText(
      /Anyone who hasn't connected their own can pick a model from any of these in a conversation\./,
    ),
  ).toBeDefined();
  expect(view.queryByText(/Your Bots can use any of these/)).toBeNull();
});

test("Replace key opens on the key even where the server also signs in to that provider", async () => {
  orgSignIns = ["anthropic", "openai"];
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("openai", {
      ready: false,
      problem: { code: "key-refused", detail: "OpenAI refused the key." },
    }),
  ];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai");
  const [replace] = await view.findAllByRole("link", { name: /Replace key/ });
  await user.click(replace);
  await view.findByRole("heading", { name: "Reconnect OpenAI API key" });
  // Its way in, not the first one offered: a key connection asks for the key.
  expect(
    view
      .getByRole("tab", { name: "Use an API key" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(view.getByLabelText(/API key/)).toBeDefined();
});

test("removing a person's last own connection says what happens next, and sends them to connect one when it is required", async () => {
  personal = PERSONAL;
  personalList = [entry("anthropic", { isDefault: true })];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/anthropic?owner=personal");
  expect(
    await view.findByText(
      "Remove it and Bots can't work for you until you connect another.",
    ),
  ).toBeDefined();
  // After the removal the server says the person has no AI, and one is required.
  personal = { ...PERSONAL, uses: "none" };
  await disconnectConfirmed(view, user);
  await waitFor(() =>
    expect(`${window.location.pathname}${window.location.search}`).toBe(
      "/onboarding?step=ai",
    ),
  );
});

test("removing a person's last own connection where the organization has an AI says Bots use the organization's", async () => {
  personal = {
    ...PERSONAL,
    organization: { ready: true, provider: "openai" },
  };
  personalList = [entry("anthropic", { isDefault: true })];
  const { view } = renderAt("/settings/providers/anthropic?owner=personal");
  expect(
    await view.findByText(
      "Remove it and Bots use your organization's AI for you.",
    ),
  ).toBeDefined();
});

test("disconnecting the organization's last connection on OpenBot Cloud says Bots work only for people with their own", async () => {
  personal = PERSONAL;
  orgList = [entry("anthropic", { isDefault: true })];
  const { view } = renderAt("/settings/providers/anthropic");
  expect(
    await view.findByText(
      "Disconnect it and Bots work only for people who connected their own AI.",
    ),
  ).toBeDefined();
});

test("disconnecting the default with exactly one other left removes it alone, and says which becomes the default", async () => {
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/anthropic");
  expect(
    await view.findByText(
      "Bots will use OpenAI API key when nobody picked a model.",
    ),
  ).toBeDefined();
  expect(view.queryByRole("radio")).toBeNull();
  await disconnectConfirmed(view, user);
  // The server makes the one left the default; the app asks for nothing else.
  await waitFor(() =>
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      `DELETE ${ORG}/ai-connections/anthropic`,
    ]),
  );
});

test("after a disconnect the page goes back to AI providers, not to the provider it just disconnected", async () => {
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/openai");
  await view.findByRole("button", { name: "Disconnect" });
  // The list is read again before everything the removal changed is: the page loses its entry first.
  personalDelay = 300;
  await disconnectConfirmed(view, user);
  await waitFor(() => expect(at(router)).toBe("/settings/providers"));
  expect(view.queryByText("OpenAI isn't connected.")).toBeNull();
});

test("disconnecting the default when none of the others can run says they stay, with no default", async () => {
  const stopped = {
    ready: false,
    problem: { code: "key-refused", detail: "The key was refused." },
  };
  orgList = [
    entry("anthropic", { isDefault: true }),
    entry("openai", stopped),
    entry("google", {
      login: "endpoint",
      model: "gemini-3.8-flash",
      ...stopped,
    }),
  ];
  const { view } = renderAt("/settings/providers/anthropic");
  expect(
    await view.findByText(
      "It's the default AI, and none of the others can run now. Disconnect it and there's no default until you fix one and make it the default.",
    ),
  ).toBeDefined();
  expect(view.queryByText(/until you connect another/)).toBeNull();
  expect(view.queryByRole("radio")).toBeNull();
});

test("Change on a connection that isn't the default changes that one: its provider, no other to pick", async () => {
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/openai");
  await user.click(await view.findByRole("link", { name: /^Change/ }));
  await view.findAllByRole("heading", { name: "Change OpenAI API key" });
  expect(at(router)).toBe("/settings/providers/openai/change");
  // Open on its provider: no grid of others to choose from.
  expect(view.queryByRole("button", { name: /Anthropic/ })).toBeNull();
  await user.type(view.getByLabelText(/API key/), "sk-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  await waitFor(() =>
    expect(writes()).toEqual([
      {
        method: "POST",
        path: `${ORG}/ai-connections`,
        body: { provider: "openai", login: "api-key", apiKey: "sk-example" },
      },
    ]),
  );
});

test("Change on a connection that isn't the default keeps to its provider: its tile is not a way to another", async () => {
  orgList = [entry("anthropic", { isDefault: true }), entry("openai")];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai/change");
  await view.findAllByRole("heading", { name: "Change OpenAI API key" });
  const providers = view.getByRole("group", { name: "AI provider" });
  expect(within(providers).queryByText("Change")).toBeNull();
  await user.click(within(providers).getByText("OpenAI"));
  // Still on OpenAI: no grid of others to pick, which would add one instead of changing this one.
  expect(view.queryByRole("button", { name: /Google Gemini/ })).toBeNull();
  expect(view.getByLabelText(/API key/)).toBeDefined();
});

/** Change one connection with a new key, from its own page's Change. */
async function changeWithKey(path: string) {
  const { view, router } = renderAt(path);
  const user = userEvent.setup({ document });
  await user.type(await view.findByLabelText(/API key/), "sk-example");
  await user.click(view.getByRole("button", { name: /Connect/ }));
  return { view, router };
}

test("after changing one, it says what the server answered: beside the default, even with no default", async () => {
  orgList = [entry("openai"), entry("anthropic", { login: "api-key" })];
  const { view, router } = await changeWithKey(
    "/settings/providers/anthropic/change",
  );
  expect(
    await view.findByText(/Pick one of its models in a conversation/),
  ).toBeDefined();
  // Changing one goes back to its own page, where the person started.
  expect(at(router)).toBe("/settings/providers/anthropic?connected=added");
});

test("after changing the provider that is the default, it says the next message runs on it", async () => {
  personal = PERSONAL;
  personalList = [
    entry("openai", { isDefault: true }),
    entry("anthropic", { login: "api-key" }),
  ];
  const { view, router } = await changeWithKey(
    "/settings/providers/openai/change?owner=personal",
  );
  expect(await view.findByText(/Your next message runs on it/)).toBeDefined();
  expect(at(router)).toBe(
    "/settings/providers/openai?owner=personal&connected=in-use",
  );
});

/*
 * Reported on 1.2.18 (Mark, OpenBot Desktop): a ChatGPT plan beside the default read "Fix it before
 * you make it the default" with Make default greyed, though the server's own words were "make it the
 * default to use it"; and once removed, Connect another AI offered OpenAI's key alone, so the plan
 * could never be connected again. Inside Desktop the organization's list offers Desktop's own plans
 * and sign-ins as the setup window does, and a plan that only waits to be the default can be made it.
 *
 * Desktop is the IPC Tauri injects, standing in for its page commands as desktop_page.rs names them.
 */
let desktopCalls: { what: string; args?: unknown }[] = [];

function inDesktop() {
  desktopCalls = [];
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string, args?: Record<string, unknown>) => {
      const what = command.replace("plugin:openbot-desktop|", "");
      desktopCalls.push({ what, args });
      switch (what) {
        case "ai_providers":
          return [];
        case "begin_plan_sign_in":
          return { url: "https://auth.openai.com/oauth/authorize?synthetic=1" };
        case "finish_plan_sign_in":
        case "cancel_plan_sign_in":
        case "settle_ai_connection":
          return null;
        case "prepare_ai_connection":
          return { ready: true };
      }
      throw `command ${command} not found`;
    },
    transformCallback: () => 0,
  };
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

/** What Desktop was asked about signing in and switching the AI. */
const SWITCH_COMMANDS = new Set([
  "begin_plan_sign_in",
  "finish_plan_sign_in",
  "prepare_ai_connection",
  "settle_ai_connection",
]);
const desktopAsked = () =>
  desktopCalls
    .filter((call) => SWITCH_COMMANDS.has(call.what))
    .map((call) => call.what);

const ENDPOINT_DEFAULT = entry("openai-compatible", {
  login: "endpoint",
  endpointHost: "127.0.0.1:14882",
  model: "gpt-4.1-mini",
  isDefault: true,
});

const PLAN_WAITING = entry("openai", {
  login: "plan",
  ready: false,
  connectedAt: "2026-11-21T09:00:00.000Z",
  problem: {
    code: "unreachable",
    detail:
      "Your ChatGPT plan only runs while it's the default AI. Make it the default to use it.",
  },
});

test("inside Desktop, a plan that only runs as the default can be made the default: its engine starts first", async () => {
  inDesktop();
  orgList = [{ ...ENDPOINT_DEFAULT }, { ...PLAN_WAITING }];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai");
  const make = await view.findByRole("button", { name: "Make default" });
  expect((make as HTMLButtonElement).disabled).toBe(false);
  await user.click(make);
  await waitFor(() =>
    expect(desktopAsked()).toEqual([
      "prepare_ai_connection",
      "settle_ai_connection",
    ]),
  );
  expect(
    desktopCalls.find((call) => call.what === "prepare_ai_connection"),
  ).toEqual({
    what: "prepare_ai_connection",
    args: { provider: "openai", login: "plan" },
  });
  expect(writes()).toEqual([
    { method: "POST", path: `${ORG}/ai-connections/openai/make-default` },
  ]);
  expect(orgList?.find((one) => one.id === "openai")?.isDefault).toBe(true);
});

test("inside Desktop, Connect another AI offers the ChatGPT plan again after it was removed, and connects it as the default", async () => {
  inDesktop();
  orgList = [{ ...ENDPOINT_DEFAULT }];
  const user = userEvent.setup({ document });
  const { view, router } = renderAt("/settings/providers/new");
  await user.click(await view.findByRole("button", { name: /^OpenAI/ }));
  // The plan first, as at setup, with the key beside it.
  const plan = await view.findByRole("tab", { name: "Sign in with my plan" });
  expect(plan.getAttribute("aria-selected")).toBe("true");
  expect(view.getByRole("tab", { name: "Use an API key" })).toBeDefined();
  await user.click(view.getByRole("button", { name: "Sign in with OpenAI" }));
  const openai = await view.findByRole("button", { name: /^OpenAI/ });
  await waitFor(() =>
    expect(
      within(openai).getByRole("img", { name: "Connected" }),
    ).toBeDefined(),
  );
  expect(at(router)).toBe("/settings/providers/new");
  // Desktop signs in and starts the plan's engine; the server adds it and makes it the default.
  expect(desktopAsked()).toEqual([
    "begin_plan_sign_in",
    "finish_plan_sign_in",
    "prepare_ai_connection",
    "settle_ai_connection",
  ]);
  expect(writes()).toEqual([
    {
      method: "POST",
      path: `${ORG}/ai-connections`,
      body: { provider: "openai", login: "plan" },
    },
    { method: "POST", path: `${ORG}/ai-connections/openai/make-default` },
  ]);
  // The endpoint stays connected beside it.
  expect(orgList?.map((one) => one.id)).toEqual([
    "openai-compatible",
    "openai",
  ]);
});

test("inside Desktop, Sign in again on a ChatGPT plan opens Desktop's plan sign-in, not an API key", async () => {
  inDesktop();
  orgList = [{ ...ENDPOINT_DEFAULT }, { ...PLAN_WAITING }];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/openai");
  await user.click(await view.findByRole("link", { name: /Sign in again/ }));
  expect(
    await view.findByRole("button", { name: "Sign in with OpenAI" }),
  ).toBeDefined();
  expect(view.queryByLabelText(/API key/)).toBeNull();
});

test("outside Desktop, the organization's list still offers no Desktop plan where the server runs none", async () => {
  orgList = [{ ...ENDPOINT_DEFAULT }];
  orgSignIns = [];
  const user = userEvent.setup({ document });
  const { view } = renderAt("/settings/providers/new");
  await user.click(await view.findByRole("button", { name: /^OpenAI/ }));
  expect(view.queryByRole("tab", { name: "Sign in with my plan" })).toBeNull();
  expect(view.getByLabelText(/API key/)).toBeDefined();
});

test("a provider already connected is listed with the first ones, never behind Show more", async () => {
  orgList = [
    { ...ENDPOINT_DEFAULT },
    entry("litellm", {
      login: "endpoint",
      endpointHost: "litellm.example.com",
      model: "gpt-4.1-mini",
    }),
  ];
  const { view } = renderAt("/settings/providers/new");
  const litellm = await view.findByRole("button", { name: /^LiteLLM/ });
  expect(within(litellm).getByRole("img", { name: "Connected" })).toBeDefined();
  // The ones not connected stay behind Show more.
  expect(view.queryByRole("button", { name: /^TrustedRouter/ })).toBeNull();
});

/*
 * One source for a person's own AI. FOUND 1 JAN 2027: on OpenBot Cloud, with the organization on an
 * Anthropic API key and a person's own Claude plan and ChatGPT plan, Admin → AI providers drew only
 * the Claude plan (the one getPersonalAiConnection names) while Settings listed both.
 */
const TWO_PLANS = {
  organization: {
    ...ORG_CONNECTION,
    provider: "anthropic",
    login: "api-key",
    keySet: true,
  } satisfies AiConnection,
  personal: {
    ...PERSONAL,
    connection: { ...ORG_CONNECTION, provider: "anthropic", login: "plan" },
    organization: { ready: true, provider: "anthropic" },
  } satisfies PersonalAiConnection,
  list: () => [
    entry("anthropic", { login: "plan", isDefault: true }),
    entry("openai", {
      login: "plan",
      connectedAt: "2026-11-21T09:00:00.000Z",
    }),
  ],
};

/** The providers the "Your AI" section links to, each as a person's own. */
async function ownProvidersListed(
  view: ReturnType<typeof renderAt>["view"],
  page: string,
) {
  const heading = await view.findByRole("heading", { name: "Your AI" });
  const section = heading.closest("section");
  if (!section) throw new Error("Your AI is not a section");
  const rows = await waitFor(() => {
    const found = within(section)
      .getAllByRole("link")
      .map((link) => new URL(link.getAttribute("href") ?? "", "http://x"))
      .filter(
        (href) =>
          href.pathname.startsWith(`${page}/`) &&
          !href.pathname.endsWith("/new") &&
          href.searchParams.get("owner") === "personal",
      );
    expect(found.length).toBeGreaterThan(0);
    return found;
  });
  return rows.map((href) => href.pathname.slice(page.length + 1)).sort();
}

test("a person's own Claude plan and ChatGPT plan are both listed in Settings and in Admin → AI providers", async () => {
  orgConnection = TWO_PLANS.organization;
  orgList = [entry("anthropic", { login: "api-key", isDefault: true })];
  personal = TWO_PLANS.personal;
  personalList = TWO_PLANS.list();

  const settings = renderAt("/settings/providers");
  expect(
    await ownProvidersListed(settings.view, "/settings/providers"),
  ).toEqual(["anthropic", "openai"]);
  cleanup();
  queryClient.clear();

  const admin = renderAt("/admin/providers");
  expect(await ownProvidersListed(admin.view, "/admin/providers")).toEqual([
    "anthropic",
    "openai",
  ]);
});

/** The "Your AI" section, found by its heading. */
async function yourAiSection(view: ReturnType<typeof renderAt>["view"]) {
  const heading = await view.findByRole("heading", { name: "Your AI" });
  const section = heading.closest("section");
  if (!section) throw new Error("Your AI is not a section");
  return section;
}

test("with none of their own, Settings and Admin → AI providers both say the organization's AI runs for them, and neither does once one is connected", async () => {
  orgConnection = TWO_PLANS.organization;
  orgList = [entry("anthropic", { login: "api-key", isDefault: true })];
  personal = {
    ...TWO_PLANS.personal,
    uses: "organization",
    connection: { ...ORG_CONNECTION, provider: null, login: null },
  };
  for (const [own, says] of [
    [[], true],
    [[entry("openai", { login: "plan", isDefault: true })], false],
  ] as const)
    for (const screen of ["/settings/providers", "/admin/providers"]) {
      personalList = [...own];
      const { view } = renderAt(screen);
      const section = await yourAiSection(view);
      // Settled: the rows are in, the last one the way to connect one.
      await within(section).findByRole("link", {
        name: own.length ? /Connect another AI/ : /Connect your AI/,
      });
      expect(
        within(section).queryByText(USES_ORGANIZATION, { exact: false }) !==
          null,
      ).toBe(says);
      cleanup();
      queryClient.clear();
    }
});

test("every screen that lists a person's own AI folds it one way: the whole list, or the one from before on an older server", () => {
  const list = { connections: TWO_PLANS.list(), signIns: [] };
  expect(
    ownAiConnections(TWO_PLANS.personal, list).map((one) => one.provider),
  ).toEqual(["anthropic", "openai"]);
  // An OpenBot older than several connections: the one connection it names.
  expect(
    ownAiConnections(TWO_PLANS.personal, null).map((one) => one.provider),
  ).toEqual(["anthropic"]);
  // None of their own: nothing, never a row for no provider.
  expect(
    ownAiConnections(
      {
        ...TWO_PLANS.personal,
        uses: "organization",
        connection: { ...ORG_CONNECTION, provider: null, login: null },
      },
      null,
    ),
  ).toEqual([]);
  // An answer with no connection at all, as a server may send it over the wire: none, never a
  // throw that blanks the screen reading it (onboarding's AI step lost its buttons that way).
  const noConnection = JSON.parse(
    JSON.stringify({ ...TWO_PLANS.personal, connection: null }),
  );
  expect(ownAiConnections(noConnection, null)).toEqual([]);
  expect(ownAiConnections(noConnection, undefined)).toEqual([]);
});
