import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemorySources } from "@/components/memory/sources";
import { CheckInRoutePage } from "@/components/suggestions/check-in-page";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH } from "./conversations-api";
import {
  type ApiRequest,
  MEMORY,
  memoryContract,
  memorySourceBody,
  page,
  problem,
  requestOf,
  served,
} from "./learning-api";
import { CHECK_INS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/** A Bot's Memory page: the apps that feed it facts, and its background research. */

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

const source = (id: string, botId: string, title: string) =>
  memorySourceBody({ id, title, botId, toolRef: "mcp/drive/search" });

const research = (id: string, agentId: string, focus: string) => ({
  id,
  botId: agentId,
  conversationId: `channel-${agentId}`,
  focus,
  enabled: true,
  intervalMinutes: 240,
  nextRunAt: "2026-10-09T12:00:00Z",
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
});

const requested: string[] = [];
/** The writes the page sent, as the server got them. */
const writes: ApiRequest[] = [];
/** A refusal the server gives the next write, or none. */
let refuseWrite: string | null = null;
/** The settings the Drive files source takes. */
let searchSettings: Record<string, unknown> = {};
type ServedTool = {
  ref: string;
  title: string;
  app?: string;
  label?: string;
  description: string;
  inputSchema: Record<string, unknown>;
};
/** What the Bot can read into memory, as the server lists it: by app, then by name. */
const SOURCES_SERVED = (): ServedTool[] => [
  {
    ref: "composio-github/GITHUB_LIST_ISSUES_ASSIGNED_TO_THE_AUTHENTICATED_USER",
    title: "GitHub: Issues assigned to you",
    app: "GitHub",
    label: "Issues assigned to you",
    description: "Open issues assigned to you, across your repositories.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    ref: "composio-github/GITHUB_LIST_PULL_REQUESTS",
    title: "GitHub: Pull requests in a repository",
    app: "GitHub",
    label: "Pull requests in a repository",
    description: "The open pull requests in one repository.",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string" } },
    },
  },
  {
    ref: "mcp/drive/search",
    title: "Google Drive: Files",
    app: "Google Drive",
    label: "Files",
    description: "The files in your Google Drive.",
    inputSchema: { properties: searchSettings },
  },
  {
    ref: "composio-slack/SLACK_FETCH_CONVERSATION_HISTORY",
    title: "Slack: A channel's messages",
    app: "Slack",
    label: "A channel's messages",
    description: "The messages posted in one Slack channel.",
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string", title: "Channel" } },
      required: ["channel"],
    },
  },
];
/** The sources the next list answers with: the server's own, unless a test says otherwise. */
let tools: () => ServedTool[] = SOURCES_SERVED;
function serving() {
  requested.length = 0;
  writes.length = 0;
  refuseWrite = null;
  searchSettings = {};
  tools = SOURCES_SERVED;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const request = requestOf(input, init);
    requested.push(request.path);
    if (request.method !== "GET") {
      writes.push(request);
      if (refuseWrite) {
        const detail = refuseWrite;
        refuseWrite = null;
        return problem(400, detail, "VALIDATION_ERROR");
      }
      if (request.method === "POST" && request.path === MEMORY.sources) {
        const body = request.body ?? {};
        return served(memoryContract.CreateMemorySourceResponse, {
          imported: 3,
          source: memorySourceBody({
            id: "s3",
            botId: body.botId,
            toolRef: body.toolRef,
            title: body.title,
            args: body.args,
          }),
        });
      }
      return Response.json({ ok: true });
    }
    if (request.path === MEMORY.sources) {
      return page(memoryContract.ListMemorySourcesResponse, "sources", [
        source("s1", "expenses", "Receipts folder"),
        source("s2", "knowledge", "Wiki pages"),
      ]);
    }
    if (request.path.endsWith("/memory-source-tools")) {
      return page(
        memoryContract.ListMemorySourceToolsResponse,
        "tools",
        tools(),
      );
    }
    if (pathOf(url) === CHECK_INS_PATH) {
      return Response.json({
        nextCursor: null,
        checkIns: [
          research("p1", "expenses", "Unpaid invoices"),
          research("p2", "knowledge", "Stale pages"),
        ],
        allowed: true,
      });
    }
    if (url.split("?")[0] === CONVERSATIONS_PATH) {
      return Response.json({ conversations: [], nextCursor: null });
    }
    return (
      answerBotsList(input, init, {
        visible: [
          { id: "expenses", name: "Expenses" },
          { id: "knowledge", name: "Knowledge" },
        ],
      }) ?? Response.json({})
    );
  }) as unknown as typeof fetch;
}

/** Drawn under a router: a check-in's row is a link to its page. */
function draw(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => node,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("only this Bot's sources are listed, and its app actions load without picking a Bot", async () => {
  serving();
  const view = draw(<MemorySources agentId="expenses" />);
  expect(await view.findByText("Receipts folder")).toBeTruthy();
  expect(view.queryByText("Wiki pages")).toBeNull();
  expect(view.queryByRole("combobox", { name: /^Bot/ })).toBeNull();
  await waitFor(() => expect(requested).toContain(MEMORY.tools("expenses")));
});

test("only this Bot's background research is listed, with no Bot to pick", async () => {
  serving();
  const view = draw(<ProactiveResearchSettings agentId="expenses" />);
  expect(await view.findByText(/Unpaid invoices/)).toBeTruthy();
  expect(view.queryByText(/Stale pages/)).toBeNull();
  expect(view.queryByRole("combobox", { name: /^Bot/ })).toBeNull();
});

/** Opens Add source for the Expenses Bot and the list of what it can read. */
async function openPicker(view: ReturnType<typeof draw>) {
  const user = userEvent.setup({ document });
  await view.findByText("Receipts folder");
  await user.click(view.getByRole("button", { name: "Add source" }));
  const field = await view.findByRole("combobox", { name: "What to read" });
  await waitFor(() => expect(field.hasAttribute("disabled")).toBe(false));
  await user.click(field);
  return user;
}

/** Opens Add source for the Expenses Bot and chooses its Google Drive files. */
async function openAddSource(view: ReturnType<typeof draw>) {
  const user = await openPicker(view);
  const drive = await view.findByRole("group", { name: "Google Drive" });
  await user.click(within(drive).getByRole("option", { name: "Files" }));
  return user;
}

/** The text of what names an element by `aria-labelledby`. */
const labelOf = (element: Element) =>
  document.getElementById(element.getAttribute("aria-labelledby") ?? "")
    ?.textContent ?? null;

/** The names of the options the open list shows, under each app's heading. */
function listed(view: ReturnType<typeof draw>) {
  return within(view.getByRole("listbox"))
    .getAllByRole("group")
    .map((group) => ({
      app: labelOf(group),
      sources: within(group).getAllByRole("option").map(labelOf),
    }));
}

test("Add source lists what the Bot can read under each app, by a readable name that says what it brings in", async () => {
  serving();
  const view = draw(<MemorySources agentId="expenses" />);
  await openPicker(view);
  await view.findAllByRole("option");
  expect(listed(view)).toEqual([
    {
      app: "GitHub",
      sources: ["Issues assigned to you", "Pull requests in a repository"],
    },
    { app: "Google Drive", sources: ["Files"] },
    { app: "Slack", sources: ["A channel's messages"] },
  ]);
  // Each option is named by its own name and described by what it brings into memory.
  expect(
    view.getByRole("option", {
      name: "Issues assigned to you",
      description: "Open issues assigned to you, across your repositories.",
    }),
  ).toBeTruthy();
  expect(view.getByRole("group", { name: "Slack" })).toBeTruthy();
});

test("searching narrows the list by app or what a source reads, and adding the one chosen sends it", async () => {
  serving();
  const view = draw(<MemorySources agentId="expenses" />);
  const user = await openPicker(view);
  const search = await view.findByRole("combobox", { name: "Search sources" });
  await user.type(search, "slack");
  await waitFor(() =>
    expect(listed(view)).toEqual([
      { app: "Slack", sources: ["A channel's messages"] },
    ]),
  );
  // By what it brings in, too: "pull requests" is no source's app.
  await user.clear(search);
  await user.type(search, "pull requests");
  await waitFor(() =>
    expect(listed(view)).toEqual([
      { app: "GitHub", sources: ["Pull requests in a repository"] },
    ]),
  );
  await user.clear(search);
  await user.type(search, "slack");
  await user.click(
    await view.findByRole("option", { name: "A channel's messages" }),
  );
  // The source is named after what was chosen, until the person names it.
  const name = (await view.findByLabelText("Source name")) as HTMLInputElement;
  expect(name.value).toBe("Slack: A channel's messages");
  expect(
    view.getByRole("combobox", { name: "What to read" }).textContent,
  ).toContain("Slack: A channel's messages");
  await user.type(await view.findByLabelText(/^Channel/), "C0123");
  await user.click(view.getByRole("button", { name: "Add and sync source" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const created = writes.find(
    (write) => write.method === "POST" && write.path === MEMORY.sources,
  );
  expect(created?.body).toEqual({
    botId: "expenses",
    toolRef: "composio-slack/SLACK_FETCH_CONVERSATION_HISTORY",
    title: "Slack: A channel's messages",
    args: { channel: "C0123" },
  });
});

test("a name the person typed stays when they choose another source", async () => {
  serving();
  const view = draw(<MemorySources agentId="expenses" />);
  const user = await openAddSource(view);
  const name = (await view.findByLabelText("Source name")) as HTMLInputElement;
  expect(name.value).toBe("Google Drive: Files");
  await user.clear(name);
  await user.type(name, "Team drive");
  await user.click(view.getByRole("combobox", { name: "What to read" }));
  await user.click(
    await view.findByRole("option", { name: "Issues assigned to you" }),
  );
  expect(name.value).toBe("Team drive");
});

test("from a server that sends no app or name of its own, the sources are still grouped by app", async () => {
  serving();
  tools = () =>
    SOURCES_SERVED().map(({ app: _app, label: _label, ...tool }) => tool);
  const view = draw(<MemorySources agentId="expenses" />);
  await openPicker(view);
  await view.findAllByRole("option");
  expect(listed(view).map((group) => group.app)).toEqual([
    "GitHub",
    "Google Drive",
    "Slack",
  ]);
  expect(listed(view)[1]?.sources).toEqual(["Files"]);
});

test("a Bot with no app to read from says how to give it one, with no empty list", async () => {
  serving();
  tools = () => [];
  const view = draw(<MemorySources agentId="expenses" />);
  const user = userEvent.setup({ document });
  await view.findByText("Receipts folder");
  await user.click(view.getByRole("button", { name: "Add source" }));
  // A Button drawn as the router's link, as on every page that leads to another.
  const apps = await view.findByRole("button", { name: "Open Connectors" });
  expect(apps.getAttribute("href")).toBe("/bots/expenses/apps");
  expect(view.queryByRole("combobox", { name: "What to read" })).toBeNull();
  expect(
    (
      view.getByRole("button", {
        name: "Add and sync source",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

test("an action setting called name is its own field, not the source name", async () => {
  serving();
  searchSettings = { name: { type: "string" } };
  const view = draw(<MemorySources agentId="expenses" />);
  await openAddSource(view);
  const setting = await view.findByLabelText("name");
  expect(setting).not.toBe(view.getByLabelText("Source name"));
});

test("reopening Add source after a failure keeps the draft but not the failure", async () => {
  serving();
  const view = draw(<MemorySources agentId="expenses" />);
  const user = await openAddSource(view);
  await user.clear(view.getByLabelText("Source name"));
  await user.type(view.getByLabelText("Source name"), "Invoices");
  refuseWrite = "That folder cannot be read.";
  await user.click(view.getByRole("button", { name: "Add and sync source" }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "That folder cannot be read.",
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(view.getByRole("button", { name: "Add source" }));
  const name = (await view.findByLabelText("Source name")) as HTMLInputElement;
  expect(name.value).toBe("Invoices");
  expect(view.queryByRole("alert")).toBeNull();
});

test("a refused Run now says why on the check-in's page", async () => {
  serving();
  const view = draw(<CheckInRoutePage checkInId="p1" />);
  const user = userEvent.setup({ document });
  refuseWrite = "Research is paused.";
  await user.click(await view.findByRole("button", { name: /^Run now/ }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Research is paused.",
  );
});
