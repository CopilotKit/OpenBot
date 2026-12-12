import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

/**
 * A finished turn in which a Bot read its browser's console, its failed requests and one request in detail, then
 * answered: as a page of its own for browser-log-step-layout.test.tsx to bundle and load in a real browser, drawn by
 * the transcript the app draws, through the renderers the app registers, from the answers a stored thread keeps.
 */

const ANSWER =
  "The form fails because the orders API answers 500: it says the item is out of stock.";

const FAILED = {
  id: "r3",
  tabId: "t1",
  at: "2026-12-11T10:00:00.300Z",
  method: "POST",
  url: "https://shop.example.com/api/orders?cart=42&session=[masked]",
  resourceType: "fetch",
  status: 500,
  mimeType: "application/json",
  size: 31,
  durationMs: 142,
  failure: null,
};

const STEPS: { name: string; args: unknown; result: unknown }[] = [
  {
    name: "openbot_browser_console_messages",
    args: {},
    result: {
      ok: true,
      messages: [
        {
          id: "c1",
          tabId: "t1",
          at: "2026-12-11T10:00:00.000Z",
          level: "log",
          text: "checkout ready",
          url: "https://shop.example.com/assets/app.4f9c2.js",
          line: 3,
        },
        {
          id: "c2",
          tabId: "t1",
          at: "2026-12-11T10:00:00.100Z",
          level: "warning",
          text: "[Deprecation] Synchronous XMLHttpRequest on the main thread is deprecated because of its detrimental effects to the end user's experience.",
          url: "https://shop.example.com/assets/vendor.js",
          line: 1180,
        },
        {
          id: "c3",
          tabId: "t1",
          at: "2026-12-11T10:00:00.200Z",
          level: "info",
          text: "Cart 42 has 3 items",
          url: null,
          line: null,
        },
        {
          id: "c4",
          tabId: "t1",
          at: "2026-12-11T10:00:00.400Z",
          level: "error",
          text: "Uncaught (in promise) Error: Order failed: 500 Internal Server Error\n    at submitOrder (app.4f9c2.js:12:9)",
          url: "https://shop.example.com/assets/app.4f9c2.js",
          line: 12,
        },
      ],
      dropped: 0,
    },
  },
  {
    name: "openbot_browser_network_requests",
    args: {},
    result: {
      ok: true,
      requests: [
        {
          ...FAILED,
          id: "r1",
          method: "GET",
          url: "https://shop.example.com/checkout",
          resourceType: "document",
          status: 200,
          mimeType: "text/html",
          size: 18_400,
          durationMs: 310,
        },
        {
          ...FAILED,
          id: "r2",
          method: "GET",
          url: "https://shop.example.com/assets/app.4f9c2.js",
          resourceType: "script",
          status: 200,
          mimeType: "text/javascript",
          size: 241_002,
          durationMs: 95,
        },
        FAILED,
        {
          ...FAILED,
          id: "r4",
          method: "GET",
          url: "https://cdn.nowhere.example/widgets/reviews.js",
          resourceType: "script",
          status: null,
          size: null,
          mimeType: null,
          durationMs: 12,
          failure: "net::ERR_NAME_NOT_RESOLVED",
        },
      ],
      dropped: 0,
    },
  },
  {
    name: "openbot_browser_network_request",
    args: { id: "r3", includeBody: true },
    result: {
      ok: true,
      ...FAILED,
      requestHeaders: [
        { name: "content-type", value: "application/json" },
        { name: "cookie", value: "[redacted]" },
        { name: "authorization", value: "[redacted]" },
      ],
      responseHeaders: [
        { name: "content-type", value: "application/json; charset=utf-8" },
        { name: "x-request-id", value: "req_8f2b1c90d4e34a7f9e6b" },
      ],
      body: {
        text: '{"error":"out_of_stock","message":"Item 1182 is out of stock","retryable":false}',
        truncated: false,
      },
    },
  },
];

const TURN: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "The checkout form on that page won't submit. Why?",
  },
  ...STEPS.flatMap((step, index): Message[] => [
    {
      id: `a-${index}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `call-${index}`,
          type: "function",
          function: { name: step.name, arguments: JSON.stringify(step.args) },
        },
      ],
    },
    {
      id: `t-${index}`,
      role: "tool",
      toolCallId: `call-${index}`,
      content: JSON.stringify(step.result),
    },
  ]),
  { id: "a-answer", role: "assistant", content: ANSWER },
];

/** The server, as far as this conversation asks it anything: no approvals are waiting. */
const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  const approvals = approvalInboxResponse(url.pathname, {
    enabled: false,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

function Page() {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
      <ComputerTools />
      <TooltipProvider>
        <main className="flex h-svh flex-col bg-background text-foreground">
          <ChatTranscript
            busy={false}
            messages={TURN}
            restoring={false}
            threadId="thread-1"
          />
        </main>
      </TooltipProvider>
    </CopilotKitProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
