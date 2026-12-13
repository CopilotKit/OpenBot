import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { parse } from "yaml";
import { ComputerView } from "@/components/computer/computer-view";
import {
  GetBotBrowserNetworkRequestResponse,
  ListBotBrowserConsoleMessagesResponse,
  ListBotBrowserNetworkRequestsResponse,
} from "@/lib/api/generated/browsers/browsers.zod";
import type {
  BrowserConsoleMessage,
  BrowserNetworkRequest,
  BrowserNetworkRequestDetail,
} from "@/lib/api/generated/model";
import { botBrowserKeys } from "@/lib/bot-browser/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/**
 * DEVELOPER TOOLS IN A BOT'S BROWSER, through the Bot's screen as a person opens it full size, against the API as the
 * spec describes it: the console and network log answer with the spec's own examples, each answer checked against the
 * generated schemas, and the server keeps a tab's log as the computer does (newest last, `since` the last id read, an
 * unknown `since` read as left out, a request updated in place under its id when it finishes). Reading the log needs no
 * control, so every case here has the Bot holding the wheel.
 */

beforeAll(() => {
  GlobalRegistrator.register();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Example = { value: unknown };
const spec = parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
    "utf8",
  ),
) as { components: { examples: Record<string, Example> } };
function example<T>(name: string): T {
  const found = spec.components.examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${name} example`);
  return structuredClone(found) as T;
}

const ME = "user-me";
const SINCE = "2026-12-11T17:00:00.000Z";
const TAB = "tab_1";

let bots = 0;
let botId = "";
let offered = true;
let consoleLog: BrowserConsoleMessage[] = [];
let networkLog: BrowserNetworkRequest[] = [];
let details: Record<string, BrowserNetworkRequestDetail> = {};
/** Every read of the log: its path and query. */
const reads: { path: string; query: URLSearchParams }[] = [];

const control: ComputerControlState = {
  holder: "bot",
  since: SINCE,
  requested: false,
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
};

function state(): BotBrowserApiState {
  return {
    open: true,
    recorder: {
      connected: false,
      phase: "idle",
      actions: 0,
      narration: "external",
    },
    tabs: [
      {
        id: TAB,
        url: "https://app.example.com/reports",
        title: "Reports",
        active: true,
      },
    ],
    mine: false,
    recordingIsMine: false,
  };
}

/** A tab's log as the server answers it: after `since` when it knows the id, else the newest `limit`. */
function answerLog<T extends { id: string; tabId: string }>(
  log: T[],
  query: URLSearchParams,
): { entries: T[]; dropped: number } {
  const limit = Number(query.get("limit") ?? "100");
  expect(limit).toBeGreaterThanOrEqual(1);
  expect(limit).toBeLessThanOrEqual(500);
  const tab = query.get("tabId");
  const mine = tab ? log.filter((entry) => entry.tabId === tab) : log;
  const since = query.get("since");
  const at = since ? mine.findIndex((entry) => entry.id === since) : -1;
  const after = at === -1 ? mine : mine.slice(at + 1);
  return { entries: after.slice(-limit), dropped: 0 };
}

async function server(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input, "http://openbot.invalid");
  const path = url.pathname;
  const method = init?.method ?? "GET";
  const computer = `/api/v2/organizations/default/computers/${encodeURIComponent(botId)}`;
  const browser = `${computer}/browser`;
  if (path === ME_PATH)
    return meResponse({
      user: { id: ME, email: "me@example.com", role: "user", onboarding: null },
    });
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      edition: "team",
      botComputers: true,
      ...(offered ? { botBrowserLogs: true } : {}),
    });
  if (path === `${computer}/control`) return Response.json(control);
  if (path === `${computer}/screenshot`)
    return Response.json({
      base64: "AAAA",
      width: 1280,
      height: 800,
      capturedAt: SINCE,
      url: "https://app.example.com/reports",
    });
  if (path === computer) return Response.json({ botId, state: "ready" });
  if (path === browser && method === "GET") return Response.json(state());
  if (path === `${browser}/console` && method === "GET") {
    reads.push({ path, query: url.searchParams });
    const { entries, dropped } = answerLog(consoleLog, url.searchParams);
    return Response.json(
      ListBotBrowserConsoleMessagesResponse.parse({
        messages: entries,
        dropped,
      }),
    );
  }
  if (path === `${browser}/network` && method === "GET") {
    reads.push({ path, query: url.searchParams });
    const { entries, dropped } = answerLog(networkLog, url.searchParams);
    return Response.json(
      ListBotBrowserNetworkRequestsResponse.parse({
        requests: entries,
        dropped,
      }),
    );
  }
  if (path.startsWith(`${browser}/network/`) && method === "GET") {
    const id = decodeURIComponent(path.slice(`${browser}/network/`.length));
    const found = details[id];
    if (!found) return new Response(null, { status: 404 });
    const withBody = url.searchParams.get("body") === "true";
    const { body, ...rest } = found;
    return Response.json(
      GetBotBrowserNetworkRequestResponse.parse(
        withBody ? { ...rest, body } : { ...rest, body: null },
      ),
    );
  }
  return new Response(null, { status: 404 });
}

class QuietSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send() {}
  close() {}
}

const originalFetch = global.fetch;
const originalSocket = globalThis.WebSocket;
let originalDecode: typeof HTMLImageElement.prototype.decode;

beforeEach(() => {
  queryClient.clear();
  bots += 1;
  botId = `reports-${bots}`;
  offered = true;
  reads.length = 0;
  consoleLog = example<{ messages: BrowserConsoleMessage[] }>(
    "BotBrowserConsoleExample",
  ).messages;
  networkLog = example<{ requests: BrowserNetworkRequest[] }>(
    "BotBrowserNetworkExample",
  ).requests;
  const failing = example<BrowserNetworkRequestDetail>(
    "BrowserNetworkRequestDetailExample",
  );
  details = { [failing.id]: failing };
  global.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      server(String(input), init),
    { preconnect: originalFetch.preconnect },
  );
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
  originalDecode = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});
afterEach(() => {
  cleanup();
  // What this file's deployment answered stays out of the next file's (the capabilities never go stale).
  queryClient.clear();
  global.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  HTMLImageElement.prototype.decode = originalDecode;
});

async function openScreen() {
  const view = render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ComputerView computerId={botId} name="Reports" />
      </QueryClientProvider>
    </StrictMode>,
  );
  const user = userEvent.setup({ document });
  await user.click(
    view.getByRole("button", { name: "Open the Bot's screen full size" }),
  );
  const dialog = within(
    await view.findByRole("dialog", { name: "The Bot's screen" }),
  );
  await dialog.findByRole("tablist", { name: "Tabs" });
  return { dialog, user };
}

/** Opens Developer tools from the bar and answers the panel. */
async function openDevTools(
  dialog: ReturnType<typeof within>,
  user: ReturnType<typeof userEvent.setup>,
) {
  const button = await dialog.findByRole("button", {
    name: "Developer tools",
  });
  expect(button.getAttribute("aria-pressed")).toBe("false");
  await user.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  return within(dialog.getByRole("region", { name: "Developer tools" }));
}

const page = () => within(document.body);
/**
 * The panel's next once-a-second read, asked now: the same read the interval makes (its `since`, its merge), only
 * without waiting a second for it. Only what is on screen is read; a closed panel's log is not.
 */
const nextRead = () =>
  queryClient.invalidateQueries({ queryKey: botBrowserKeys.all });
const consoleReads = () =>
  reads.filter((read) => read.path.endsWith("/console"));
const networkReads = () =>
  reads.filter((read) => read.path.endsWith("/network"));
const dataRows = (panel: ReturnType<typeof within>) =>
  within(panel.getByRole("table", { name: "Network requests" }))
    .getAllByRole("row")
    .slice(1)
    .filter((row) => row.querySelector("button[aria-expanded]"));

test("an OpenBot that keeps no log offers no Developer tools, and is never asked for one", async () => {
  offered = false;
  const { dialog } = await openScreen();
  await waitFor(() =>
    expect(dialog.getByRole("textbox", { name: "Address" })).toBeTruthy(),
  );
  await settleReactWork();
  expect(dialog.queryByRole("button", { name: "Developer tools" })).toBeNull();
  expect(reads).toEqual([]);
});

test("the panel's top edge is a separator the keyboard moves, between a shortest and a tallest, and its height is kept for the person", async () => {
  window.localStorage.clear();
  const { dialog, user } = await openScreen();
  await openDevTools(dialog, user);
  const edge = () =>
    dialog.getByRole("separator", { name: "Resize developer tools" });
  const value = () => Number(edge().getAttribute("aria-valuenow"));
  const shortest = Number(edge().getAttribute("aria-valuemin"));
  const tallest = Number(edge().getAttribute("aria-valuemax"));
  expect(shortest).toBeLessThan(value());
  expect(value()).toBeLessThan(tallest);
  const start = value();

  edge().focus();
  await user.keyboard("{ArrowUp}{ArrowUp}");
  expect(value()).toBeGreaterThan(start);
  const raised = value();
  await user.keyboard("{End}");
  expect(value()).toBe(tallest);
  await user.keyboard("{ArrowUp}");
  expect(value()).toBe(tallest);
  await user.keyboard("{Home}");
  expect(value()).toBe(shortest);
  await user.keyboard("{ArrowDown}");
  expect(value()).toBe(shortest);
  for (let step = 0; step < 40 && value() < raised; step += 1)
    await user.keyboard("{ArrowUp}");
  expect(value()).toBe(raised);

  // Closed and opened again, the panel comes back at the height the person left it.
  const button = dialog.getByRole("button", { name: "Developer tools" });
  await user.click(button);
  expect(dialog.queryByRole("separator")).toBeNull();
  await user.click(button);
  await waitFor(() => expect(value()).toBe(raised));
  // Kept under the person, so somebody else on this computer keeps their own.
  expect(
    Object.keys(window.localStorage).some((key) => key.endsWith(`:${ME}`)),
  ).toBe(true);
});

test("the console reads the tab shown while the Bot drives, follows it from the last id, filters by level and clears the view only", async () => {
  const { dialog, user } = await openScreen();
  const panel = await openDevTools(dialog, user);
  const tabs = panel.getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent)).toEqual(["Console", "Network"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

  const list = await panel.findByRole("list", { name: "Console messages" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  const [log, error] = within(list).getAllByRole("listitem");
  expect(log?.getAttribute("data-level")).toBe("log");
  expect(error?.getAttribute("data-level")).toBe("error");
  // The first read is the tab's whole log, asked of the tab shown.
  expect(consoleReads()[0]?.query.get("tabId")).toBe(TAB);
  expect(consoleReads()[0]?.query.get("since")).toBeNull();

  // The page writes again: the next read asks only after the last id held, and the new line is added at the bottom.
  consoleLog.push({
    id: "con_43",
    tabId: TAB,
    at: "2026-12-11T17:02:55.000Z",
    level: "warning",
    text: "Slow response from /v1/reports/summary",
  });
  await nextRead();
  await waitFor(() =>
    expect(
      within(panel.getByRole("list", { name: "Console messages" }))
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-level")),
    ).toEqual(["log", "error", "warning"]),
  );
  expect(
    consoleReads().some((read) => read.query.get("since") === "con_42"),
  ).toBe(true);

  // Errors only.
  await user.click(panel.getByRole("combobox", { name: "Level" }));
  await user.click(await page().findByRole("option", { name: "Errors" }));
  await waitFor(() =>
    expect(
      within(panel.getByRole("list", { name: "Console messages" }))
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-level")),
    ).toEqual(["error"]),
  );
  await user.click(panel.getByRole("combobox", { name: "Level" }));
  await user.click(await page().findByRole("option", { name: "All levels" }));

  // Clear empties the view; what the page writes after it shows, and nothing before it comes back.
  await user.click(panel.getByRole("button", { name: "Clear" }));
  await waitFor(() =>
    expect(panel.queryByRole("list", { name: "Console messages" })).toBeNull(),
  );
  consoleLog.push({
    id: "con_44",
    tabId: TAB,
    at: "2026-12-11T17:02:56.000Z",
    level: "info",
    text: "Retrying",
    // The page's own script, whose address is a folder: named as Chrome's console names it.
    url: "https://app.example.com/",
    line: 16,
  });
  await nextRead();
  await waitFor(() =>
    expect(
      within(panel.getByRole("list", { name: "Console messages" }))
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-level")),
    ).toEqual(["info"]),
  );
  const [retrying] = within(
    panel.getByRole("list", { name: "Console messages" }),
  ).getAllByRole("listitem");
  expect(retrying?.textContent).toContain("(index):16");
});

test("the network tab marks the failed request, filters to failures, opens its headers and body, and follows a pending request to its answer", async () => {
  const { dialog, user } = await openScreen();
  const panel = await openDevTools(dialog, user);
  await user.click(panel.getByRole("tab", { name: "Network" }));
  await panel.findByRole("table", { name: "Network requests" });
  expect(dataRows(panel)).toHaveLength(2);
  const [page200, api500] = dataRows(panel);
  expect(page200?.getAttribute("data-failed")).toBeNull();
  expect(api500?.getAttribute("data-failed")).toBe("true");

  // A request sent and not answered yet, which the computer updates in place when it is.
  networkLog.push({
    id: "net_140",
    tabId: TAB,
    at: new Date().toISOString(),
    method: "POST",
    url: "https://api.example.com/v1/reports/export",
    resourceType: "fetch",
    status: null,
    failure: null,
  });
  await nextRead();
  await waitFor(() => expect(dataRows(panel)).toHaveLength(3));
  networkLog[2] = {
    ...(networkLog[2] as BrowserNetworkRequest),
    status: 503,
    durationMs: 120,
  };
  await nextRead();
  await waitFor(() =>
    expect(dataRows(panel)[2]?.getAttribute("data-failed")).toBe("true"),
  );
  // It was read again from just before it, not after the last id.
  expect(
    networkReads().some((read) => read.query.get("since") === "net_131"),
  ).toBe(true);
  expect(dataRows(panel)).toHaveLength(3);

  // Failed only.
  await user.click(panel.getByRole("checkbox", { name: "Failed only" }));
  await waitFor(() => expect(dataRows(panel)).toHaveLength(2));

  // Its detail, under its row: headers first, credentials redacted, and the body only when asked.
  const open = within(dataRows(panel)[0] as HTMLElement).getByRole("button");
  expect(open.getAttribute("title")).toBe(
    "https://api.example.com/v1/reports/summary",
  );
  await user.click(open);
  expect(open.getAttribute("aria-expanded")).toBe("true");
  const response = await panel.findByRole("region", {
    name: "Response headers",
  });
  expect(within(response).getByText("set-cookie")).toBeTruthy();
  expect(within(response).getByText("[redacted]")).toBeTruthy();
  expect(panel.queryByRole("region", { name: "Response body" })).toBeNull();
  await user.click(panel.getByRole("button", { name: "Show response body" }));
  const body = await panel.findByRole("region", { name: "Response body" });
  expect(body.textContent).toContain('"code":"REPORTS_DOWN"');

  // Closed again from the bar: no more reads.
  await user.click(dialog.getByRole("button", { name: "Developer tools" }));
  expect(
    dialog
      .getByRole("button", { name: "Developer tools" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(dialog.queryByRole("region", { name: "Developer tools" })).toBeNull();
  await settleReactWork();
  const after = reads.length;
  await nextRead();
  await settleReactWork();
  expect(reads.length).toBe(after);
});
