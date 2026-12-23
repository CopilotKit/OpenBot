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
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AddServerPage } from "@/components/connections/add-server-page";
import { CreateAppBody } from "@/lib/api/generated/apps/apps.zod";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { APPS_PATH, appBody } from "./apps-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Add custom MCP, for a server that reads its key from a header of its own (x-api-key,
 * x-consumer-api-key) rather than Authorization: Bearer. Key header is asked only once a key is
 * typed, and what it says goes to createApp as tokenHeader, beside the key. Left empty, the request
 * carries no tokenHeader and the key goes as Authorization: Bearer, as before. The server is faked
 * at the fetch boundary in the API's own shapes, and every body is checked against the spec's schema.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const added: Record<string, unknown>[] = [];

beforeEach(() => {
  added.length = 0;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "usr_admin",
    email: "admin@example.com",
    name: "admin",
    role: "admin",
  } as never);
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.invalid").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
    if (path === APPS_PATH && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      added.push(body);
      return Response.json(
        appBody({
          id: "acme",
          title: String(body.title),
          url: String(body.url),
          provenance: "custom",
          signIn: false,
        }),
        { status: 201 },
      );
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});

function draw() {
  const root = createRootRoute({ component: Outlet });
  const form = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/new",
    component: () => <AddServerPage from="admin" />,
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins",
    component: () => <p data-testid="apps-list">Apps</p>,
  });
  const history = createMemoryHistory({
    initialEntries: ["/admin/plugins/new"],
  });
  const router = createRouter({
    routeTree: root.addChildren([form, list]),
    history,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, person: userEvent.setup({ document }) };
}

async function fillNameAndAddress(
  view: ReturnType<typeof draw>["view"],
  person: ReturnType<typeof draw>["person"],
) {
  const name = await view.findByLabelText("Name");
  await settleReactWork();
  await person.type(name, "Acme");
  await person.type(
    view.getByLabelText("Server address"),
    "https://mcp.acme.example/mcp",
  );
}

describe("Add custom MCP, Key header", () => {
  test("a key with its own header: the request carries tokenHeader beside the key", async () => {
    const { view, history, person } = draw();
    await fillNameAndAddress(view, person);
    // No key yet, so nothing to say which header it goes in.
    expect(view.queryByLabelText(/^Key header/)).toBeNull();
    await person.type(view.getByLabelText(/^Key/), "sk-live-123");
    const header = await view.findByLabelText(/^Key header/);
    expect(view.container.textContent).toContain(
      "Leave it empty to send the key as Authorization: Bearer.",
    );
    await person.type(header, "x-consumer-api-key");
    await person.click(
      view.getByRole("button", { name: "Add custom MCP connector" }),
    );
    await waitFor(() =>
      expect(added).toEqual([
        {
          from: "address",
          title: "Acme",
          url: "https://mcp.acme.example/mcp",
          token: "sk-live-123",
          tokenHeader: "x-consumer-api-key",
          visibility: "private",
        },
      ]),
    );
    // What was sent is what the spec takes.
    expect(CreateAppBody.safeParse(added[0]).success).toBe(true);
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins"),
    );
  });

  test("a key with Key header left empty: no tokenHeader, so it goes as Authorization: Bearer", async () => {
    const { view, person } = draw();
    await fillNameAndAddress(view, person);
    await person.type(view.getByLabelText(/^Key/), "sk-live-123");
    await view.findByLabelText(/^Key header/);
    await person.click(
      view.getByRole("button", { name: "Add custom MCP connector" }),
    );
    await waitFor(() =>
      expect(added).toEqual([
        {
          from: "address",
          title: "Acme",
          url: "https://mcp.acme.example/mcp",
          token: "sk-live-123",
          visibility: "private",
        },
      ]),
    );
  });

  test("a header name that isn't one is caught before anything is sent", async () => {
    const { view, person } = draw();
    await fillNameAndAddress(view, person);
    await person.type(view.getByLabelText(/^Key/), "sk-live-123");
    await person.type(await view.findByLabelText(/^Key header/), "x api key");
    await person.click(
      view.getByRole("button", { name: "Add custom MCP connector" }),
    );
    await view.findByText(
      "A header name is letters, numbers and hyphens, such as x-api-key.",
    );
    expect(added).toEqual([]);
  });
});
