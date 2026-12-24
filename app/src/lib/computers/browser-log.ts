import {
  getBotBrowserNetworkRequest,
  listBotBrowserConsoleMessages,
  listBotBrowserNetworkRequests,
} from "@/lib/api/generated/browsers/browsers";
import type {
  BrowserConsoleMessage,
  BrowserNetworkRequest,
  BrowserNetworkRequestDetail,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { failedComputerCall, problemAsToday, type ToolOutcome } from "./call";

/**
 * A Bot's three reads of its browser's log: the page's console, its network requests, and one request in detail. The
 * names and shapes of the leaders' agent tools (Chrome DevTools MCP's `list_console_messages`, `list_network_requests`,
 * `get_network_request`; Playwright MCP's `browser_console_messages`, `browser_network_requests`,
 * `browser_network_request`), in OpenBot's own namespace.
 *
 * In a person's run the server holds these tools and answers them itself, for every Bot, connected or built in
 * (the server's headless tools, through its gateway). The page answers them only where the server holds none, through
 * the same log the person's Developer tools panel reads (listBotBrowserConsoleMessages, listBotBrowserNetworkRequests,
 * getBotBrowserNetworkRequest). Either way the Bot gets the same answer: `{ ok: true, ...the log }`, or why not.
 */
export const BROWSER_LOG_TOOL = {
  console: "openbot_browser_console_messages",
  network: "openbot_browser_network_requests",
  request: "openbot_browser_network_request",
} as const;

/** How many entries a Bot gets when it does not say, and the most it may ask for. */
export const BROWSER_LOG_LIMIT = { default: 50, max: 200 } as const;

/**
 * The words the model reads for each tool, the server's own (computer/browser-log-words.ts in the backend). Short on
 * purpose: every Bot is sent these on its first call, inside its prefix budget.
 */
export const BROWSER_LOG_DESCRIPTIONS = {
  [BROWSER_LOG_TOOL.console]:
    "Read the console of the page in your browser, newest last. Use it when a page or form fails. Secrets are masked.",
  [BROWSER_LOG_TOOL.network]:
    "List the page's network requests, newest last, with status and why one failed. Use it when a page or form fails. Secrets are masked.",
  [BROWSER_LOG_TOOL.request]:
    "Read one request's headers, and its text body with includeBody. Credentials are redacted.",
} as const;

/** What each argument is, in the model's words: only where its name doesn't say it. */
export const BROWSER_LOG_PARAMETERS = {
  since: "Only entries after this id.",
  id: "From openbot_browser_network_requests.",
} as const;

/** What a Bot is told for a request that is not in the log: the server's words. */
export const BROWSER_REQUEST_GONE =
  "That request isn't in the browser's log: it may be too old, or the browser was cleared. List the requests again with openbot_browser_network_requests and use an id from that list.";

export const CONSOLE_LEVELS = [
  "log",
  "info",
  "warning",
  "error",
  "debug",
] as const;
export type ConsoleLevel = (typeof CONSOLE_LEVELS)[number];

export type ConsoleInput = {
  level?: ConsoleLevel;
  since?: string;
  limit?: number;
};
export type NetworkInput = {
  failedOnly?: boolean;
  resourceType?: string;
  since?: string;
  limit?: number;
};
export type RequestInput = { id: string; includeBody?: boolean };

/**
 * A call that did not come back, said as every computer call says it (`failedComputerCall`). `missing` answers a 404,
 * where the call has a sentence of its own for it.
 */
async function answered(
  read: () => Promise<object>,
  missing?: ToolOutcome,
): Promise<ToolOutcome> {
  try {
    return { ok: true, ...(await read()) };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      return { ok: false, reason: "Stopped.", stopped: true };
    if (error instanceof ClientError && error.status === 404 && missing)
      return missing;
    if (error instanceof ClientError)
      return failedComputerCall(error.status, problemAsToday(error));
    return {
      ok: false,
      reason: "The assistant's computer could not be reached.",
    };
  }
}

const limitOf = (asked: number | undefined) =>
  Math.min(
    Math.max(1, Math.trunc(asked ?? BROWSER_LOG_LIMIT.default)),
    BROWSER_LOG_LIMIT.max,
  );

export function readConsole(
  botId: string,
  input: ConsoleInput,
  signal?: AbortSignal,
): Promise<ToolOutcome> {
  return answered(() =>
    listBotBrowserConsoleMessages(
      organizationId(),
      botId,
      {
        ...(input.level ? { level: input.level } : {}),
        ...(input.since ? { since: input.since } : {}),
        limit: limitOf(input.limit),
      },
      signal ? { signal } : {},
    ),
  );
}

export function readNetwork(
  botId: string,
  input: NetworkInput,
  signal?: AbortSignal,
): Promise<ToolOutcome> {
  return answered(() =>
    listBotBrowserNetworkRequests(
      organizationId(),
      botId,
      {
        ...(input.failedOnly ? { failedOnly: true } : {}),
        ...(input.resourceType ? { resourceType: input.resourceType } : {}),
        ...(input.since ? { since: input.since } : {}),
        limit: limitOf(input.limit),
      },
      signal ? { signal } : {},
    ),
  );
}

export function readRequest(
  botId: string,
  input: RequestInput,
  signal?: AbortSignal,
): Promise<ToolOutcome> {
  return answered(
    () =>
      getBotBrowserNetworkRequest(
        organizationId(),
        botId,
        input.id,
        input.includeBody ? { body: true } : {},
        signal ? { signal } : {},
      ),
    // Not in the log: too old, or the browser was cleared. Said as the server's tool says it.
    { ok: false, notFound: true, reason: BROWSER_REQUEST_GONE },
  );
}

/*
 * WHAT A STEP'S ANSWER CARRIES, read back for its card. From the answer alone, so a conversation opened again draws
 * the same card from the result it kept.
 */

export type ConsoleRead = {
  messages: BrowserConsoleMessage[];
  dropped: number;
  notRunning: boolean;
};
export type NetworkRead = {
  requests: BrowserNetworkRequest[];
  dropped: number;
  notRunning: boolean;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export function consoleRead(answer: unknown): ConsoleRead | null {
  if (!isObject(answer) || !Array.isArray(answer.messages)) return null;
  return {
    messages: answer.messages.filter(
      (entry): entry is BrowserConsoleMessage =>
        isObject(entry) && typeof entry.text === "string",
    ),
    dropped: typeof answer.dropped === "number" ? answer.dropped : 0,
    notRunning: answer.browserNotRunning === true,
  };
}

export function networkRead(answer: unknown): NetworkRead | null {
  if (!isObject(answer) || !Array.isArray(answer.requests)) return null;
  return {
    requests: answer.requests.filter(
      (entry): entry is BrowserNetworkRequest =>
        isObject(entry) &&
        typeof entry.url === "string" &&
        typeof entry.method === "string",
    ),
    dropped: typeof answer.dropped === "number" ? answer.dropped : 0,
    notRunning: answer.browserNotRunning === true,
  };
}

export function requestRead(
  answer: unknown,
): BrowserNetworkRequestDetail | null {
  if (
    !isObject(answer) ||
    typeof answer.url !== "string" ||
    typeof answer.method !== "string"
  )
    return null;
  return {
    ...(answer as unknown as BrowserNetworkRequestDetail),
    requestHeaders: Array.isArray(answer.requestHeaders)
      ? (answer.requestHeaders as BrowserNetworkRequestDetail["requestHeaders"])
      : [],
    responseHeaders: Array.isArray(answer.responseHeaders)
      ? (answer.responseHeaders as BrowserNetworkRequestDetail["responseHeaders"])
      : [],
  };
}

/** Whether a request went wrong: no answer at all, or an answer of 400 or more. */
export function requestFailed(request: BrowserNetworkRequest): boolean {
  return (
    Boolean(request.failure) ||
    (typeof request.status === "number" && request.status >= 400)
  );
}
