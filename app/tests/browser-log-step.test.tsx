import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import * as ReactCoreV2 from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import {
  approvalInboxResponse,
  approvalModePath,
  approvalModeResponse,
} from "./approvals-api";

/**
 * A Bot's read of its browser's log, as the conversation draws it: the step line, and the card it opens to, live and
 * after a reload (both drawn from the step's answer alone, which is what the stored thread keeps). And the page's own
 * answer to the tool, where the server holds none: through the same log the person's Developer tools panel reads,
 * against a server that answers its routes as the real one does (shared/bot-browser.ts shapes; 404 for a request no
 * longer in the log).
 */

type Registered = Parameters<typeof ReactCoreV2.useFrontendTool>[0];
const registered: Registered[] = [];
// Each test's own spies and registrations, restored after it (tests/support/each-test-starts-clean.ts).
beforeEach(() => {
  registered.length = 0;
  spyOn(ReactCoreV2, "useCopilotKit").mockImplementation(
    () => ({ copilotkit: { stopAgent: () => undefined } }) as never,
  );
  spyOn(ReactCoreV2, "useFrontendTool").mockImplementation((tool) => {
    if (!registered.some((entry) => entry.name === tool.name))
      registered.push(tool as unknown as Registered);
  });
});

const FAILED = {
  id: "r3",
  tabId: "t1",
  at: "2026-12-11T10:00:00.300Z",
  method: "POST",
  url: "https://shop.example/api/orders?cart=42",
  resourceType: "fetch",
  status: 500,
  mimeType: "application/json",
  size: 31,
  durationMs: 42,
  failure: null,
};
const UNREACHABLE = {
  ...FAILED,
  id: "r4",
  method: "GET",
  url: "https://cdn.nowhere.example/app.js",
  resourceType: "script",
  status: null,
  size: null,
  failure: "net::ERR_NAME_NOT_RESOLVED",
};
const FINE = {
  ...FAILED,
  id: "r1",
  method: "GET",
  url: "https://shop.example/checkout",
  resourceType: "document",
  status: 200,
  mimeType: "text/html",
  size: 18_400,
};
const CONSOLE = {
  messages: [
    {
      id: "c1",
      tabId: "t1",
      at: "2026-12-11T10:00:00.000Z",
      level: "log",
      text: "checkout ready",
      url: "https://shop.example/app.js",
      line: 3,
    },
    {
      id: "c2",
      tabId: "t1",
      at: "2026-12-11T10:00:00.100Z",
      level: "warning",
      text: "Slow network detected",
      url: null,
      line: null,
    },
    {
      id: "c3",
      tabId: "t1",
      at: "2026-12-11T10:00:00.200Z",
      level: "error",
      text: "Order failed: 500 Internal Server Error",
      url: "https://shop.example/app.js",
      line: 12,
    },
  ],
  dropped: 0,
};

const asked: string[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const path = String(input);
    {
      const approvals = approvalInboxResponse(path, { requests: [] });
      if (approvals) return approvals;
    }
    const url = new URL(path, "http://localhost/");
    // An ordinary conversation, which doesn't ask before each step.
    if (url.pathname.endsWith(approvalModePath("thread-1")))
      return approvalModeResponse(false);
    if (url.pathname.includes("/browser/"))
      asked.push(url.pathname + url.search);
    if (url.pathname.endsWith("/browser/console"))
      return Response.json(CONSOLE);
    if (url.pathname.endsWith("/browser/network"))
      return Response.json({
        requests:
          url.searchParams.get("failedOnly") === "true"
            ? [FAILED, UNREACHABLE]
            : [FINE, FAILED, UNREACHABLE],
        dropped: 0,
      });
    if (url.pathname.endsWith("/browser/network/r3"))
      return Response.json({
        ...FAILED,
        requestHeaders: [{ name: "cookie", value: "[redacted]" }],
        responseHeaders: [{ name: "content-type", value: "application/json" }],
        body: { text: '{"error":"out of stock"}', truncated: false },
      });
    if (url.pathname.includes("/browser/network/"))
      return Response.json(
        {
          type: "https://open.bot/errors/not-found",
          title: "Not found.",
          status: 404,
          detail: "That request isn't in the browser's log.",
          code: "NOT_FOUND",
        },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  asked.length = 0;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function withQueries(ui: ReactElement) {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queries}>{ui}</QueryClientProvider>,
  );
}

function tool(name: string): Registered {
  if (!registered.some((entry) => entry.name === name)) {
    withQueries(<ComputerTools />);
    cleanup();
  }
  const found = registered.find((entry) => entry.name === name);
  if (!found) throw new Error(`${name} is not registered.`);
  return found;
}

/** One call, drawn by the renderer the app registered for it. */
function draw(name: string, answer: unknown, status = "complete") {
  const render = tool(name).render as unknown as (
    props: Record<string, unknown>,
  ) => ReactElement;
  return withQueries(
    render({
      name,
      toolCallId: `${name}-call`,
      args: {},
      status,
      result: answer === undefined ? undefined : JSON.stringify(answer),
    }),
  );
}

/** The page's own answer to a call, where the server holds none. */
async function answer(name: string, input: Record<string, unknown>) {
  const handler = tool(name).handler as unknown as (
    input: Record<string, unknown>,
    context: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  return handler(input, { agent: { agentId: "bot-1", threadId: "thread-1" } });
}

test("the console reads as a step that opens to each message, an error and a warning marked", async () => {
  const view = draw("openbot_browser_console_messages", {
    ok: true,
    ...CONSOLE,
  });
  // The step's line says what it found.
  expect(view.getByText("1 error, 3 messages")).toBeTruthy();
  const card = within(view.getByRole("region", { name: "The page's console" }));
  const rows = card.getAllByRole("listitem");
  expect(rows.map((row) => row.getAttribute("data-level"))).toEqual([
    "log",
    "warning",
    "error",
  ]);
  // A reader hears the level beside each message, and where it came from.
  expect(rows[2]?.textContent).toContain("Error: ");
  expect(card.getByText("app.js:12")).toBeTruthy();
  expect(card.getByText("1 error")).toBeTruthy();
});

test("the requests read as a step that opens to each request, a failed one marked with why", async () => {
  const view = draw("openbot_browser_network_requests", {
    ok: true,
    requests: [FINE, FAILED, UNREACHABLE],
    dropped: 2,
  });
  expect(view.getByText("2 failed of 3 requests")).toBeTruthy();
  const card = within(
    view.getByRole("region", { name: "The page's requests" }),
  );
  const rows = card.getAllByRole("listitem");
  expect(rows.map((row) => row.hasAttribute("data-failed"))).toEqual([
    false,
    true,
    true,
  ]);
  // Its path is what shows; the whole address is its title.
  expect(card.getByText("/api/orders?cart=42").getAttribute("title")).toBe(
    FAILED.url,
  );
  expect(card.getByText("500")).toBeTruthy();
  expect(card.getByText("net::ERR_NAME_NOT_RESOLVED")).toBeTruthy();
  expect(card.getByText("2 earlier requests no longer kept.")).toBeTruthy();
});

test("a long list shows its newest rows and opens to the rest", async () => {
  const many = Array.from({ length: 20 }, (_, index) => ({
    ...FINE,
    id: `r${index}`,
    url: `https://shop.example/item/${index}`,
  }));
  const view = draw("openbot_browser_network_requests", {
    ok: true,
    requests: many,
    dropped: 0,
  });
  const card = within(
    view.getByRole("region", { name: "The page's requests" }),
  );
  expect(card.getAllByRole("listitem")).toHaveLength(8);
  // Newest last, so the newest show.
  expect(card.getByText("/item/19")).toBeTruthy();
  expect(card.queryByText("/item/0")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Show 12 more" }));
  expect(card.getAllByRole("listitem")).toHaveLength(20);
});

test("one request opens to its headers, redacted where they carry credentials, and its body", async () => {
  const view = draw("openbot_browser_network_request", {
    ok: true,
    ...FAILED,
    requestHeaders: [{ name: "cookie", value: "[redacted]" }],
    responseHeaders: [{ name: "content-type", value: "application/json" }],
    body: { text: '{"error":"out of stock"}', truncated: false },
  });
  expect(view.getByText("POST /api/orders?cart=42 · 500")).toBeTruthy();
  const card = within(view.getByRole("region", { name: "One request" }));
  expect(card.getByText("[redacted]")).toBeTruthy();
  expect(card.getByText('{"error":"out of stock"}')).toBeTruthy();
});

test("a browser that isn't running, a refusal and a step still running each read as what they are", async () => {
  let view = draw("openbot_browser_console_messages", {
    ok: true,
    messages: [],
    dropped: 0,
    browserNotRunning: true,
  });
  expect(view.getByText("browser not running")).toBeTruthy();
  cleanup();

  view = draw("openbot_browser_network_requests", {
    ok: false,
    refused: true,
    reason: "An admin has turned off Bots' browsers for you.",
  });
  expect(view.getByText("Blocked: Check the page's requests")).toBeTruthy();
  expect(view.queryByRole("region")).toBeNull();
  cleanup();

  view = draw("openbot_browser_network_requests", undefined, "executing");
  expect(view.getByText("In progress")).toBeTruthy();
});

test("where the server holds no tool, the page answers it from the Developer tools panel's log", async () => {
  const listed = await answer("openbot_browser_network_requests", {
    failedOnly: true,
  });
  expect(listed).toMatchObject({ ok: true, requests: [FAILED, UNREACHABLE] });

  const read = await answer("openbot_browser_console_messages", {
    level: "error",
    limit: 500,
  });
  expect(read).toMatchObject({ ok: true });

  const detail = await answer("openbot_browser_network_request", {
    id: "r3",
    includeBody: true,
  });
  expect(detail).toMatchObject({ ok: true, status: 500 });

  const gone = await answer("openbot_browser_network_request", { id: "r1" });
  expect(gone).toMatchObject({ ok: false, notFound: true });

  expect(asked).toEqual([
    "/api/v2/organizations/default/computers/bot-1/browser/network?failedOnly=true&limit=50",
    // A limit past the tools' most is held to it.
    "/api/v2/organizations/default/computers/bot-1/browser/console?level=error&limit=200",
    "/api/v2/organizations/default/computers/bot-1/browser/network/r3?body=true",
    "/api/v2/organizations/default/computers/bot-1/browser/network/r1",
  ]);
});
