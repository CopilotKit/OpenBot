/**
 * Settings → Computer → Coding agents: Claude Code, Codex and Cursor kept in step with OpenBot, as
 * ChatGPT's desktop app keeps them. Nothing of a tool is read until its switch is on; the switch is
 * the person's yes.
 *
 * These tests stand in for the IPC Tauri injects into the Desktop window, answering as the shell's
 * `openbot-desktop` plugin does (desktop/src-tauri/src/desktop_page.rs: `agent_sync`,
 * `set_agent_sync` and `sync_agents_now`, whose reading, sending and schedule are tested in
 * desktop/src-tauri/src/agent_sync/tests.rs). The pages, their query and mutations are the real ones.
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { CodingAgentsSection } from "@/components/settings/coding-agents";
import type { AgentSync, AgentSyncSource } from "@/lib/agent-sync/queries";
import { Route as CodingAgentsRoute } from "@/routes/_authed/settings/computer_.coding-agents";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

const HOUR = 60 * 60 * 1000;

function source(
  id: string,
  name: string,
  values: Partial<AgentSyncSource>,
): AgentSyncSource {
  return {
    id,
    name,
    found: true,
    on: false,
    conversations: true,
    setup: true,
    syncing: false,
    lastSyncedAt: null,
    lastError: null,
    lastConversations: null,
    lastSecretsDropped: 0,
    ...values,
  };
}

let sync: AgentSync;
let calls: { command: string; args?: unknown }[];
/** The app refuses commands with this, as one from before Coding agents does. */
let older = false;

/** As `desktop_agent_sync::set` answers: what changed, and a source turned on is due at once. */
async function shellInvoke(command: string, args?: Record<string, unknown>) {
  calls.push({ command, args });
  if (older) throw `command ${command.split("|")[1]} not found`;
  switch (command) {
    case "plugin:openbot-desktop|agent_sync":
      return sync;
    case "plugin:openbot-desktop|set_agent_sync": {
      const change = args as {
        source: string;
        on?: boolean;
        conversations?: boolean;
        setup?: boolean;
      };
      sync = {
        ...sync,
        sources: sync.sources.map((kept) => {
          if (kept.id !== change.source) return kept;
          const next = {
            ...kept,
            on: change.on ?? kept.on,
            conversations: change.conversations ?? kept.conversations,
            setup: change.setup ?? kept.setup,
          };
          return { ...next, syncing: next.on && !kept.on };
        }),
      };
      return sync;
    }
    case "plugin:openbot-desktop|sync_agents_now":
      sync = {
        ...sync,
        sources: sync.sources.map((kept) =>
          kept.id === args?.source ? { ...kept, syncing: true } : kept,
        ),
      };
      return sync;
  }
  throw `command ${command} not found`;
}

const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  older = false;
  sync = {
    everyMinutes: 60,
    windowDays: 30,
    sources: [
      source("claude-code", "Claude Code", {}),
      source("codex", "Codex", {
        on: true,
        lastSyncedAt: Date.now() - 2 * HOUR,
        lastConversations: 12,
        lastSecretsDropped: 2,
      }),
      source("cursor", "Cursor", { found: false }),
    ],
  };
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderWith(Page: ComponentType | "screen") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The screen at its own address, or a piece of it drawn alone.
  const router =
    Page === "screen"
      ? createRouter({
          routeTree: routeTreeWith(createRootRoute(), [
            real(CodingAgentsRoute),
          ]),
          history: createMemoryHistory({
            initialEntries: ["/settings/computer/coding-agents"],
          }),
        })
      : createRouter({
          routeTree: createRootRoute({ component: () => <Page /> }),
          history: createMemoryHistory({ initialEntries: ["/"] }),
        });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const renderScreen = () => renderWith("screen");

/** The section a tool's rows are in, by its heading. */
async function sectionOf(view: ReturnType<typeof render>, name: string) {
  const heading = await view.findByRole("heading", { name });
  const section = heading.closest("section");
  if (!section) throw new Error(`no section for ${name}`);
  return within(section as HTMLElement);
}

const checked = (element: HTMLElement) => element.getAttribute("aria-checked");
const disabled = (element: HTMLElement) =>
  element.hasAttribute("data-disabled") ||
  element.hasAttribute("disabled") ||
  element.getAttribute("aria-disabled") === "true";

test("a tool that is off says nothing is read, and what it brings can be chosen before the yes", async () => {
  const view = renderScreen();
  const claude = await sectionOf(view, "Claude Code");
  const keep = claude.getByRole("switch", { name: "Keep Claude Code in step" });
  expect(checked(keep)).toBe("false");
  expect(
    claude.getByText(
      "Off. OpenBot reads nothing from it until you turn this on.",
    ),
  ).toBeTruthy();
  expect(claude.queryByRole("button", { name: "Sync now" })).toBeNull();
  // Nothing but the settings themselves was asked of the desktop app.
  expect(calls.map((call) => call.command)).toEqual([
    "plugin:openbot-desktop|agent_sync",
  ]);
  await userEvent.click(
    claude.getByRole("switch", { name: "Bring Claude Code conversations" }),
  );
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "plugin:openbot-desktop|set_agent_sync",
      args: { source: "claude-code", conversations: false },
    }),
  );
  // Still off, so still nothing read: no sync starts.
  expect(
    checked(claude.getByRole("switch", { name: "Keep Claude Code in step" })),
  ).toBe("false");
  expect(claude.queryByText("Syncing now.")).toBeNull();
});

test("turning a tool on asks the desktop app, and its row says it is syncing", async () => {
  const view = renderScreen();
  const claude = await sectionOf(view, "Claude Code");
  await userEvent.click(
    claude.getByRole("switch", { name: "Keep Claude Code in step" }),
  );
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "plugin:openbot-desktop|set_agent_sync",
      args: { source: "claude-code", on: true },
    }),
  );
  await waitFor(() =>
    expect(
      checked(claude.getByRole("switch", { name: "Keep Claude Code in step" })),
    ).toBe("true"),
  );
  expect(await claude.findByText("Syncing now.")).toBeTruthy();
});

test("a tool that is on says when it last synced, what came in and the keys left behind", async () => {
  const view = renderScreen();
  const codex = await sectionOf(view, "Codex");
  expect(
    codex.getByText(
      "Synced 2 hours ago. 12 conversations came in. 2 keys stayed on this computer.",
    ),
  ).toBeTruthy();
  await userEvent.click(codex.getByRole("button", { name: "Sync now" }));
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "plugin:openbot-desktop|sync_agents_now",
      args: { source: "codex" },
    }),
  );
  expect(await codex.findByRole("button", { name: "Syncing…" })).toBeTruthy();
});

test("choosing what a tool brings sends only that choice", async () => {
  const view = renderScreen();
  const codex = await sectionOf(view, "Codex");
  await userEvent.click(
    codex.getByRole("switch", { name: "Bring Codex conversations" }),
  );
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "plugin:openbot-desktop|set_agent_sync",
      args: { source: "codex", conversations: false },
    }),
  );
});

test("a tool not on this computer says so and can't be turned on", async () => {
  const view = renderScreen();
  const cursor = await sectionOf(view, "Cursor");
  expect(cursor.getByText("Cursor isn't on this computer.")).toBeTruthy();
  expect(
    disabled(cursor.getByRole("switch", { name: "Keep Cursor in step" })),
  ).toBe(true);
});

test("Settings → Computer's row says which tools are kept in step", async () => {
  const view = renderWith(CodingAgentsSection);
  await view.findByRole("heading", { name: "Coding agents" });
  expect(await view.findByText("Codex kept in step.")).toBeTruthy();
});

test("a desktop app from before Coding agents says to update, and draws no row on Computer", async () => {
  older = true;
  const view = renderScreen();
  expect(
    await view.findByText(
      "This version of OpenBot Desktop can't do this. Update it to bring your coding agents over.",
    ),
  ).toBeTruthy();
  cleanup();
  const row = renderWith(CodingAgentsSection);
  await waitFor(() =>
    expect(
      calls.filter((call) => call.command.endsWith("agent_sync")).length,
    ).toBe(2),
  );
  await settleReactWork();
  expect(row.queryByRole("heading", { name: "Coding agents" })).toBeNull();
});
