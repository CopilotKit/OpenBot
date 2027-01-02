/**
 * CHECK AGAIN ON A CONNECTION'S OWN PAGE. FOUND 30 DEC 2026: Settings said "then check again" of an AI
 * server that turned down every run, and the page had no button for it. Only the conversation's card
 * did, so whoever fixed the connection in Settings had to go back to a conversation to say so.
 *
 * `fetch` is a fake of the API at /api/v2/organizations/default: every answer is parsed with the
 * generated response schema, so one the spec doesn't allow fails here as it would against the server.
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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionProvider,
} from "@/lib/api/generated/model";
import {
  CheckAiConnectionResponse,
  GetAiConnectionResponse,
  GetModelCatalogueResponse,
  ListAiConnectionsResponse,
} from "@/lib/api/generated/models/models.zod";
import { connectionImagesWords } from "@/lib/models/images";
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
const { ProviderPage } = await import("@/components/settings/provider-pages");
const { providerSearch, scopeOf } = await import("@/lib/ai-connection/paths");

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

let connection: AiConnectionEntry;
let checks: { status: number; answer: unknown }[] = [];
let checked = 0;

const ORG_CONNECTION: AiConnection = {
  provider: "openai",
  login: "api-key",
  model: null,
  endpointHost: null,
  keySet: true,
  ready: true,
  source: "stored",
  editable: true,
  saved: [],
  changedAt: "2026-11-20T09:00:00.000Z",
};

function json(status: number, body: unknown) {
  return new NativeResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url,
    "http://127.0.0.1:3010",
  );
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "GET" && catalogueView(url) === "offered")
    return json(
      200,
      GetModelCatalogueResponse.parse(
        providerCatalogue("gateway", { id: "qwen3:32b", label: "qwen3:32b" }),
      ),
    );
  if (method === "GET" && url.pathname === `${ORG}/ai-connection`)
    return json(200, GetAiConnectionResponse.parse(ORG_CONNECTION));
  if (method === "GET" && url.pathname === `${ORG}/ai-connections`)
    return json(
      200,
      ListAiConnectionsResponse.parse({
        connections: [connection],
        nextCursor: null,
        signIns: [],
      }),
    );
  if (
    method === "POST" &&
    url.pathname === `${ORG}/ai-connections/${connection.id}/check`
  ) {
    checked += 1;
    const next = checks.shift();
    if (!next) throw new Error("A check nobody asked for");
    if (next.status !== 200) return json(next.status, next.answer);
    connection = CheckAiConnectionResponse.parse(next.answer);
    return json(200, connection);
  }
  // No OpenBot Cloud here: nobody brings their own AI.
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

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  global.fetch = Object.assign(fakeFetch, {
    preconnect: originalFetch.preconnect,
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  checks = [];
  checked = 0;
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** A provider's page, as Settings routes it. */
function renderProvider(provider: string) {
  const root = createRootRoute({ component: Outlet });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/settings/providers/$provider",
    component: function One() {
      const { provider: id } = one.useParams();
      const search = providerSearch(one.useSearch() as Record<string, unknown>);
      return <ProviderPage id={id} scope={scopeOf(search)} />;
    },
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/settings/providers/${provider}`],
    }),
    routeTree: root.addChildren([one]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const user = () => userEvent.setup({ document });

test("Check again: still broken says so, a failed check says why, and once it works the page says that", async () => {
  const refusing = (detail: string) =>
    entry("openai-compatible", {
      isDefault: true,
      ready: false,
      problem: { code: "refuses-runs", detail },
    });
  connection = refusing("Your own AI server turns down every request.");
  checks = [
    { status: 200, answer: refusing("It still turns down every request.") },
    {
      status: 503,
      answer: {
        type: "https://open.bot/errors/unavailable",
        title: "Unavailable",
        status: 503,
        detail: "OpenBot couldn't check just now.",
        code: "UNAVAILABLE",
      },
    },
    {
      status: 200,
      answer: entry("openai-compatible", { isDefault: true }),
    },
  ];
  const view = renderProvider("openai-compatible");
  await view.findByText("Requests turned down");
  expect(
    view.getByText("Your own AI server turns down every request."),
  ).toBeTruthy();
  // What fixes it is another model, not another key.
  expect(view.getByText("Choose another model")).toBeTruthy();
  expect(view.queryByText("Replace key")).toBeNull();

  const press = () =>
    view
      .findByRole("button", { name: "Check again" })
      .then((button) => user().click(button));
  await press();
  await view.findByText("It still turns down every request.");
  await view.findByText("Checked again just now. Still not working.");
  await press();
  await view.findByText("OpenBot couldn't check just now.");
  await press();
  await view.findByText("Working again. Your next message runs on it.");
  // Wait for the gateway’s catalogue to report no image model.
  await view.findByText(connectionImagesWords({ kind: "none" }));
  // No notice, judged once the page's reads have settled, a retry's wait included: a read that
  // fails draws its notice only after its retry, so an earlier look proves nothing.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(checked).toBe(3);
});

test("a problem no check can clear has no button to press for nothing", async () => {
  connection = entry("openai", {
    isDefault: true,
    ready: false,
    problem: { code: "no-key", detail: "This connection has no key." },
  });
  const view = renderProvider("openai");
  await view.findByText("This connection has no key.");
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(view.getByText("Replace key")).toBeTruthy();
});
