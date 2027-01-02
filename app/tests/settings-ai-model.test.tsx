/**
 * Settings → AI providers inside OpenBot Desktop, from the report: somebody on OpenBot Desktop 1.0.0 could not find
 * which AI provider they had signed in with, or change it.
 *
 * These tests stand in for the IPC Tauri injects into the Desktop window, answering as the shell's
 * `openbot-desktop` plugin does (desktop/src-tauri/src/desktop_page.rs: `ai_connection` and
 * `change_ai_connection`). The AI providers page, its queries and its mutation are the real ones.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@/components/theme-provider";
import { connectionName } from "@/lib/ai-connection/describe";
import type { DesktopAiConnection } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";
import { Route as ProvidersRoute } from "@/routes/_authed/settings/providers";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

let connection: DesktopAiConnection;
let calls: string[];

async function shellInvoke(command: string) {
  calls.push(command);
  switch (command) {
    case "plugin:openbot-desktop|ai_connection":
      return connection;
    case "plugin:openbot-desktop|change_ai_connection":
      return null;
  }
  throw `command ${command} not found`;
}

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  connection = { kind: "claude-plan", model: null, endpointHost: null };
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  // The page's other rows read the server; none of them is under test here.
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function renderProviders() {
  const router = createRouter({
    routeTree: routeTreeWith(createRootRoute(), [real(ProvidersRoute)]),
    history: createMemoryHistory({ initialEntries: ["/settings/providers"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

async function aiModelRow(view: ReturnType<typeof renderProviders>) {
  await view.findByRole("heading", { name: "AI providers" });
  return view.findByRole("button", { name: /Signed in|Uses your|Connected/ });
}

/**
 * The row, found by its role and its name: first the title every screen gives this connection
 * (connectionName, from the provider and way in this kind of Desktop connection stands for), then
 * the row's own line saying how OpenBot signs in. The title's words belong to connectionName, so a
 * change there moves this test with every other screen instead of breaking it.
 */
async function rowNamed(
  view: ReturnType<typeof renderProviders>,
  connection: Parameters<typeof connectionName>[0],
  said: string,
) {
  await view.findByRole("heading", { name: "AI providers" });
  const title = connectionName(connection);
  return view.findByRole("button", {
    name: (name) => name.startsWith(title) && name.endsWith(said),
  });
}

test("a Claude plan is named as every screen names it, signed in with the Claude plan", async () => {
  const view = renderProviders();
  const row = await rowNamed(
    view,
    { provider: "anthropic", login: "plan" },
    "Signed in with your Claude plan.",
  );
  await userEvent.click(row);
  const dialog = await view.findByRole("dialog");
  expect(within(dialog).getByText("Claude plan")).toBeTruthy();
  expect(
    within(dialog).getByText(
      "Your Bots use Anthropic. Your key or sign-in stays on this computer.",
    ),
  ).toBeTruthy();
});

test("an OpenAI API key is named as every screen names it, never showing the key", async () => {
  connection = { kind: "open-ai-api-key", model: null, endpointHost: null };
  const view = renderProviders();
  const row = await rowNamed(
    view,
    { provider: "openai", login: "api-key" },
    "Uses your OpenAI API key.",
  );
  await userEvent.click(row);
  const dialog = await view.findByRole("dialog");
  expect(within(dialog).getByText("API key")).toBeTruthy();
  expect(dialog.textContent).not.toMatch(/sk-/);
});

test("a provider's own address shows by name, with the model named in setup", async () => {
  connection = {
    kind: "compatible-endpoint",
    model: "gemini-3.8-flash",
    endpointHost: "generativelanguage.googleapis.com",
  };
  const view = renderProviders();
  await rowNamed(
    view,
    {
      provider: "google",
      login: "endpoint",
      endpointHost: "generativelanguage.googleapis.com",
    },
    "Uses your Google Gemini API key. Model: gemini-3.8-flash",
  );
});

test("Change asks the desktop app to change the AI connection", async () => {
  const view = renderProviders();
  await userEvent.click(await aiModelRow(view));
  const dialog = await view.findByRole("dialog");
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Change AI connection" }),
  );
  await waitFor(() =>
    expect(calls).toContain("plugin:openbot-desktop|change_ai_connection"),
  );
  // OpenBot is stopping and this page goes with it; nothing more to press.
  expect(
    (
      within(dialog).getByRole("button", {
        name: "Stopping OpenBot…",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

test("outside the desktop app, against a server without it, AI providers has nothing to change", async () => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  const view = renderProviders();
  await view.findByText("Set by your organization");
  expect(
    view.queryByRole("button", { name: /Signed in|Uses your/ }),
  ).toBeNull();
  expect(calls).toEqual([]);
});
