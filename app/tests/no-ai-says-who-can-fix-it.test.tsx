import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type {
  AiConnection,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  getGetAiConnectionMockHandler,
  getGetAiConnectionResponseMock,
  getGetPersonalAiConnectionMockHandler,
  getGetPersonalAiConnectionResponseMock,
} from "@/lib/api/generated/models/models.msw";
import {
  getGetPersonMockHandler,
  getGetPersonResponseMock,
} from "@/lib/api/generated/people/people.msw";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * NO AI ANYWHERE, SAID BY WHAT THIS PERSON CAN DO HERE. FOUND 15 DEC 2026: on a company's own OpenBot
 * whose configuration names a provider with no key, and where nobody may bring their own AI:
 *
 *  - Settings → AI providers told everyone, the admin included, "Set by your organization: Your Bots
 *    run on the AI your organization's admin set up". There was no AI.
 *  - Admin → AI providers said "Uses your organization's OpenAI API key" with no key anywhere.
 *
 * The admin there adds the provider's key in Admin, under Vault (the server's own sentence says so),
 * so each surface now says there is no AI and gives the admin Add a model key. A member reads the same
 * sentence with nothing to press. Where an AI is set, nothing changes. Against the generated mocks of
 * the API, so every answer is one the spec allows.
 */

setDefaultTimeout(15_000);
await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
const { ProvidersSettingsPage } = await import(
  "@/components/settings/provider-pages"
);
const { ProviderSection } = await import(
  "@/components/admin/controls/model-sections"
);

const ORG = "/api/v2/organizations/default";
const NO_AI_HERE =
  "This organization doesn't have an AI connection yet. An admin can add a model key in Admin, under Vault.";

const server = setupServer(
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  setCurrentOrganization("default");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/**
 * No key in the Vault or the configuration, as the server answers it there (read off a running
 * server on 15 Dec 2026): nothing set, and not the admin's to change in Settings.
 */
const NO_KEY: Partial<AiConnection> = {
  provider: null,
  login: null,
  model: null,
  endpointHost: null,
  source: "none",
  editable: false,
  keySet: false,
  ready: false,
  saved: [],
};

/** The configuration's OpenAI with its key: what every Bot runs on. */
const CONFIGURED: Partial<AiConnection> = {
  ...NO_KEY,
  provider: "openai",
  login: "api-key",
  source: "environment",
  ready: true,
};

function serve({
  role,
  connection,
  personal,
}: {
  role: "admin" | "member";
  connection: Partial<AiConnection>;
  personal: Partial<PersonalAiConnection>;
}) {
  const person = getGetPersonResponseMock();
  server.use(
    getGetPersonMockHandler({ ...person, person: { ...person.person, role } }),
    getGetAiConnectionMockHandler({
      ...getGetAiConnectionResponseMock(),
      ...connection,
    }),
    getGetPersonalAiConnectionMockHandler({
      ...getGetPersonalAiConnectionResponseMock(),
      ...personal,
    }),
    http.get(`*${ORG}/ai-connections`, () =>
      HttpResponse.json({ connections: [], nextCursor: null, signIns: [] }),
    ),
  );
}

/** A company's own OpenBot with no AI, nobody bringing their own. */
const companysOwnWithNoAi = (role: "admin" | "member") =>
  serve({
    role,
    connection: NO_KEY,
    personal: { available: false, required: false, uses: "none" },
  });

function renderScreen(Screen: () => ReactNode) {
  const root = createRootRoute({ component: Screen });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Settings → AI providers, an admin with no AI: says so, with Add a model key to the Vault", async () => {
  companysOwnWithNoAi("admin");
  const view = renderScreen(ProvidersSettingsPage);
  await view.findByText("No AI connected yet");
  view.getByText(NO_AI_HERE);
  const add = await view.findByRole("link", { name: "Add a model key" });
  expect(add.getAttribute("href")).toBe("/admin/credentials/new");
  expect(view.queryByText("Set by your organization")).toBeNull();
  expect(view.queryByRole("link", { name: "Connect your AI" })).toBeNull();
});

test("Settings → AI providers, a member with no AI: says so, with nothing to press", async () => {
  companysOwnWithNoAi("member");
  const view = renderScreen(ProvidersSettingsPage);
  await view.findByText("No AI connected yet");
  view.getByText(NO_AI_HERE);
  await settleReactWork();
  expect(view.queryAllByRole("link")).toEqual([]);
  expect(view.queryByText("Set by your organization")).toBeNull();
});

test("Settings → AI providers, a member where the admin set an AI: still Set by your organization", async () => {
  serve({
    role: "member",
    connection: CONFIGURED,
    personal: { available: false, required: false, uses: "organization" },
  });
  const view = renderScreen(ProvidersSettingsPage);
  await view.findByText("Set by your organization");
  expect(view.queryByText("No AI connected yet")).toBeNull();
});

test("Admin → AI providers with no key: the row says Bots can't start work, with Add a model key", async () => {
  companysOwnWithNoAi("admin");
  const view = renderScreen(ProviderSection);
  const row = (await view.findByText(/No key yet/)).closest(
    "[data-slot='item']",
  ) as HTMLElement;
  expect(row.textContent).not.toContain("Uses your organization's");
  const add = within(row).getByRole("link", { name: "Add a model key" });
  expect(add.getAttribute("href")).toBe("/admin/credentials/new");
});

test("Admin → AI providers with the configuration's key: the row is as it was, with nothing to add", async () => {
  serve({
    role: "admin",
    connection: CONFIGURED,
    personal: { available: false, required: false, uses: "organization" },
  });
  const view = renderScreen(ProviderSection);
  await view.findByText(/Set by whoever runs OpenBot/);
  expect(view.queryByRole("link", { name: "Add a model key" })).toBeNull();
});
