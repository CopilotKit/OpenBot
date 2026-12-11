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

/** The words the model reads for each tool, the server's own (computer/browser-log-words.ts in the backend). */
export const BROWSER_LOG_DESCRIPTIONS = {
  [BROWSER_LOG_TOOL.console]:
    "Read the console of the page open in your browser: what the page logged (log, info, warning, error, debug) and " +
    "its uncaught errors, newest last. Use it when a page misbehaves: it stays blank, a button does nothing, a form " +
    "won't submit or shows an error, or something you expected to load didn't. Give level to read one level only, " +
    "such as error. Give since, the id of the last message you read, to get only newer ones. Values that look like " +
    "secrets (tokens, keys, passwords) are masked, so never ask the person for them.",
  [BROWSER_LOG_TOOL.network]:
    "List the network requests the page open in your browser made, newest last: method, address, status, type, size " +
    "and how long each took, and why one failed. Use it when a page or a form fails, data doesn't load, or you need " +
    "to know which request errored. Set failedOnly to see only the requests that failed. Then read one in detail " +
    "with openbot_browser_network_request. Secrets in addresses are masked.",
  [BROWSER_LOG_TOOL.request]:
    "Read one network request from openbot_browser_network_requests in detail: its request and response headers and, " +
    "with includeBody, the start of its response body when it is text (an error message from an API, say). Give its " +
    "id. Cookies, authorization and other credential headers are redacted, and values that look like secrets are " +
    "masked.",
} as const;

/** What each argument is, in the model's words. */
export const BROWSER_LOG_PARAMETERS = {
  level: "Only messages at this level: log, info, warning, error or debug.",
  since:
    "The id of the last entry you already read. Only entries after it come back.",
  limit: "How many entries at most, newest last. 50 if you leave it out.",
  failedOnly: "Only requests that failed.",
  resourceType:
    "Only requests of this type, such as document, script, xhr, fetch or image.",
  id: "The request's id, from openbot_browser_network_requests.",
  includeBody:
    "Also return the start of the response body, when it is text. Leave it out unless you need it.",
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
