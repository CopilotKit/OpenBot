/**
 * A provider's page in AI providers says whether that connection makes pictures: the image model
 * Bots use with it, or that it can't. One read-only row, nothing to set.
 *
 * `fetch` is a fake of the API at /api/v2/organizations/default: every answer is parsed with the
 * generated response schema, so a catalogue the spec doesn't allow fails here as it would against
 * the server.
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
import { cleanup, render, within } from "@testing-library/react";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionProvider,
  ModelCatalogue,
} from "@/lib/api/generated/model";
import {
  GetAiConnectionResponse,
  GetModelCatalogueResponse,
  ListAiConnectionsResponse,
} from "@/lib/api/generated/models/models.zod";
import { queryClient } from "@/query-client";
import { MODEL_CATALOGUE_PATH } from "./models-api";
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

const CONNECTIONS = [
  entry("openai", { isDefault: true }),
  entry("google"),
  entry("anthropic"),
];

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

/** An organization with an OpenAI key, a Gemini key and a Claude plan, as the server reads it. */
const CAN_MAKE_PICTURES: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  models: [
    { id: "gpt-5.5", label: "GPT-5.5", vendor: "openai" },
    {
      id: "gemini-3.1-pro-preview",
      label: "Gemini 3.1 Pro Preview",
      vendor: "google",
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      vendor: "anthropic",
    },
  ],
  choosable: true,
  listed: true,
  // In the server's order of preference: the default first, then each maker's best before the rest.
  imageModels: [
    { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai", edits: true },
    {
      id: "gemini-3.1-flash-image",
      label: "Nano Banana 2",
      vendor: "google",
      edits: true,
    },
    {
      id: "gpt-image-2-mini",
      label: "GPT Image 2 mini",
      vendor: "openai",
      edits: true,
    },
    {
      id: "gemini-3.1-flash-lite-image",
      label: "Nano Banana 2 Lite",
      vendor: "google",
      edits: true,
    },
  ],
  imageModel: "gpt-image-2",
};

/** The same organization where an admin's Google connection is the image default. */
const GOOGLE_FIRST: ModelCatalogue = {
  ...CAN_MAKE_PICTURES,
  imageModels: [
    {
      id: "gemini-3.1-flash-image",
      label: "Nano Banana 2",
      vendor: "google",
      edits: true,
    },
    { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai", edits: true },
    {
      id: "gemini-3.1-flash-lite-image",
      label: "Nano Banana 2 Lite",
      vendor: "google",
      edits: true,
    },
    {
      id: "gpt-image-2-mini",
      label: "GPT Image 2 mini",
      vendor: "openai",
      edits: true,
    },
  ],
  imageModel: "gemini-3.1-flash-image",
};

/** The same organization where no connection can make pictures (an OpenAI key not yet verified). */
const CANT: ModelCatalogue = {
  ...CAN_MAKE_PICTURES,
  imageModels: [],
  imageModel: null,
};

let catalogue: ModelCatalogue;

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
  if (method === "GET" && url.pathname === `${ORG}/ai-connection`)
    return json(200, GetAiConnectionResponse.parse(ORG_CONNECTION));
  if (method === "GET" && url.pathname === `${ORG}/ai-connections`)
    return json(
      200,
      ListAiConnectionsResponse.parse({
        connections: CONNECTIONS,
        nextCursor: null,
        signIns: [],
      }),
    );
  if (method === "GET" && url.pathname === MODEL_CATALOGUE_PATH)
    return json(200, GetModelCatalogueResponse.parse(catalogue));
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

/** The Images row's value on a provider's page. */
async function imagesSays(provider: string): Promise<string> {
  const view = renderProvider(provider);
  const title = await view.findByText("Images");
  const row = title.closest("[data-slot=item]");
  if (!(row instanceof HTMLElement)) throw new Error("No Images row");
  // The value arrives with the catalogue, after the row.
  await within(row).findByText(/\S/, {
    selector: "[data-slot=item-actions] span",
  });
  const said =
    row.querySelector("[data-slot=item-actions] span")?.textContent ?? "";
  cleanup();
  queryClient.clear();
  return said;
}

test("a provider's page names the image model it makes pictures with, or says it can't", async () => {
  catalogue = CAN_MAKE_PICTURES;
  // The one OpenBot uses when nobody names one.
  expect(await imagesSays("openai")).toBe("Made with GPT Image 2");
  // One a person can ask for by name: Google's best, the first of its own listed, not its Lite.
  expect(await imagesSays("google")).toBe(
    "Nano Banana 2, when someone asks for it",
  );
  // Anthropic makes no pictures.
  expect(await imagesSays("anthropic")).toBe(
    "Not available with this connection",
  );

  // Google's is the default: OpenAI's best is the one to ask for, not its mini.
  catalogue = GOOGLE_FIRST;
  expect(await imagesSays("google")).toBe("Made with Nano Banana 2");
  expect(await imagesSays("openai")).toBe(
    "GPT Image 2, when someone asks for it",
  );

  catalogue = CANT;
  expect(await imagesSays("openai")).toBe("Not available with this connection");
});
