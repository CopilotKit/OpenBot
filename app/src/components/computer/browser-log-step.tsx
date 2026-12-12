import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import { ownToolLabel } from "@openbot/shared/tool-name";
import { type ReactNode, useState } from "react";
import { ToolLine } from "@/components/channels/tool-line";
import {
  IconAlertOctagon,
  IconAlertTriangle,
  IconChevronDown,
  IconChevronUp,
  IconInfoCircle,
  IconListDetails,
  IconNetwork,
  IconTerminal2,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { statusWash } from "@/components/ui/status-tint";
import type {
  BrowserConsoleMessage,
  BrowserNetworkRequest,
  BrowserNetworkRequestDetail,
} from "@/lib/api/generated/model";
import { readOutcome } from "@/lib/computers/activity";
import {
  BROWSER_LOG_TOOL,
  consoleRead,
  networkRead,
  requestFailed,
  requestRead,
} from "@/lib/computers/browser-log";
import { cn } from "@/lib/utils";

/**
 * A Bot's read of its browser's log, in the conversation: one step line, as every step a Bot takes, that opens to what
 * it read. The console as the page wrote it, each message marked by its level; the requests with their status, a failed
 * one marked; one request with its headers and body. Drawn from the step's answer alone, so a conversation opened again
 * draws the same card.
 *
 * The frame is the one the coding steps open to (a command's output, a diff), so what a Bot read on a page reads as the
 * same family. The marks are the scheme's meaning colors: destructive for an error and a failed request, warning for a
 * warning (docs/app-guidelines.md). Rows stack for the chat's narrow column.
 */

type Tool = (typeof BROWSER_LOG_TOOL)[keyof typeof BROWSER_LOG_TOOL];

/** How many rows show before the rest fold away. */
const ROWS = 8;

const WORDS: Record<Tool, { attempt: string; didNot: string }> = {
  [BROWSER_LOG_TOOL.console]: {
    attempt: "Read the page's console",
    didNot: "Didn't read the page's console",
  },
  [BROWSER_LOG_TOOL.network]: {
    attempt: "Check the page's requests",
    didNot: "Didn't check the page's requests",
  },
  [BROWSER_LOG_TOOL.request]: {
    attempt: "Read a request",
    didNot: "Didn't read a request",
  },
};

const ICONS: Record<Tool, ReactNode> = {
  [BROWSER_LOG_TOOL.console]: <IconTerminal2 aria-hidden className="size-4" />,
  [BROWSER_LOG_TOOL.network]: <IconNetwork aria-hidden className="size-4" />,
  [BROWSER_LOG_TOOL.request]: (
    <IconListDetails aria-hidden className="size-4" />
  ),
};

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The address's path and query, which is what a person scans a list of requests by; the whole address is its title. */
export function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function sizeOf(bytes: number | null | undefined): string {
  if (typeof bytes !== "number") return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function timeOf(ms: number | null | undefined): string {
  if (typeof ms !== "number") return "";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** Where a console message came from: the script's file name and its line. */
function sourceOf(message: BrowserConsoleMessage): string {
  if (!message.url) return "";
  const file = pathOf(message.url).split("?")[0]?.split("/").pop() ?? "";
  if (!file) return "";
  return typeof message.line === "number" ? `${file}:${message.line}` : file;
}

/** The first rows, and a control for the rest. A row or two past the limit shows rather than folds. */
function FoldedRows({
  total,
  children,
}: {
  total: number;
  children: (shown: number) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const folds = total > ROWS + 2;
  return (
    <>
      {children(folds && !open ? ROWS : total)}
      {folds ? (
        <Button
          aria-expanded={open}
          className="mx-1.5 mb-1.5 text-muted-foreground"
          onClick={() => setOpen((was) => !was)}
          size="xs"
          variant="ghost"
        >
          {open ? <IconChevronUp /> : <IconChevronDown />}
          {open ? "Show fewer" : `Show ${total - ROWS} more`}
        </Button>
      ) : null}
    </>
  );
}

/** The card's frame: a header row, and under it the body on the page's own background. */
function LogFrame({
  label,
  icon,
  title,
  aside,
  children,
}: {
  label: string;
  icon: ReactNode;
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="my-1.5 flex w-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-sidebar p-1.5"
    >
      <header className="flex h-7 min-w-0 items-center gap-2 px-1 text-xs">
        <span aria-hidden className="shrink-0 text-muted-foreground">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {aside}
      </header>
      <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-background">
        {children}
      </div>
    </section>
  );
}

/** Nothing to list, said in the body. */
function Nothing({ children }: { children: ReactNode }) {
  return (
    <p className="px-3 py-2.5 text-muted-foreground text-xs">{children}</p>
  );
}

function Dropped({ count, what }: { count: number; what: string }) {
  if (count <= 0) return null;
  return (
    <p className="border-border border-t px-3 py-1.5 text-muted-foreground text-xs">
      {`${plural(count, `earlier ${what}`, `earlier ${what}s`)} no longer kept.`}
    </p>
  );
}

const LEVEL_MARK: Record<
  string,
  { icon: ReactNode; words: string; row?: string }
> = {
  error: {
    icon: (
      <IconAlertOctagon aria-hidden className="size-3.5 text-destructive" />
    ),
    words: "Error",
    row: statusWash.destructive,
  },
  warning: {
    icon: <IconAlertTriangle aria-hidden className="size-3.5 text-warning" />,
    words: "Warning",
    row: statusWash.warning,
  },
  info: {
    icon: (
      <IconInfoCircle aria-hidden className="size-3.5 text-muted-foreground" />
    ),
    words: "Info",
  },
};

/** A level that is not error, warning or info: a quiet dot. An unknown level reads as a log. */
const QUIET_MARK = {
  icon: (
    <span className="flex size-3.5 items-center justify-center" aria-hidden>
      <span className="size-1.5 rounded-full bg-muted-foreground/60" />
    </span>
  ),
  words: "Log",
};

export function ConsoleCard({
  messages,
  dropped,
  notRunning,
}: {
  messages: BrowserConsoleMessage[];
  dropped: number;
  notRunning: boolean;
}) {
  const errors = messages.filter((message) => message.level === "error");
  const warnings = messages.filter((message) => message.level === "warning");
  return (
    <LogFrame
      aside={
        errors.length || warnings.length ? (
          <span className="flex shrink-0 items-center gap-1">
            {errors.length ? (
              <Badge variant="destructive">
                {plural(errors.length, "error", "errors")}
              </Badge>
            ) : null}
            {warnings.length ? (
              <Badge variant="warning">
                {plural(warnings.length, "warning", "warnings")}
              </Badge>
            ) : null}
          </span>
        ) : null
      }
      icon={ICONS[BROWSER_LOG_TOOL.console]}
      label="The page's console"
      title="Console"
    >
      {messages.length === 0 ? (
        <Nothing>
          {notRunning
            ? "The browser isn't running, so nothing is logged yet."
            : "Nothing logged."}
        </Nothing>
      ) : (
        <FoldedRows total={messages.length}>
          {(shown) => (
            <ul className="divide-y divide-border">
              {/* Newest last, as the page wrote them; folded, the newest show. */}
              {messages.slice(messages.length - shown).map((message) => {
                const mark = LEVEL_MARK[message.level] ?? QUIET_MARK;
                const source = sourceOf(message);
                return (
                  <li
                    className={cn(
                      "flex min-w-0 items-start gap-2 px-3 py-1.5",
                      "row" in mark ? mark.row : undefined,
                    )}
                    data-level={message.level}
                    key={message.id}
                  >
                    <span className="flex h-5 shrink-0 items-center">
                      {mark.icon}
                    </span>
                    <span className="sr-only">{mark.words}: </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="line-clamp-4 whitespace-pre-wrap break-words font-mono text-xs leading-5">
                        {message.text}
                      </span>
                      {source ? (
                        <span
                          className="truncate text-xs text-muted-foreground"
                          title={message.url ?? undefined}
                        >
                          {source}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </FoldedRows>
      )}
      <Dropped count={dropped} what="message" />
    </LogFrame>
  );
}

/** A request's status, as a badge: its code, or Failed for one that got no answer. */
function StatusBadge({ request }: { request: BrowserNetworkRequest }) {
  const failed = requestFailed(request);
  const words =
    typeof request.status === "number"
      ? String(request.status)
      : request.failure
        ? "Failed"
        : "Pending";
  return (
    <Badge
      className="font-mono tabular-nums"
      variant={failed ? "destructive" : "muted"}
    >
      {words}
    </Badge>
  );
}

export function NetworkCard({
  requests,
  dropped,
  notRunning,
}: {
  requests: BrowserNetworkRequest[];
  dropped: number;
  notRunning: boolean;
}) {
  const failed = requests.filter(requestFailed);
  return (
    <LogFrame
      aside={
        failed.length ? (
          <Badge variant="destructive">{`${failed.length} failed`}</Badge>
        ) : null
      }
      icon={ICONS[BROWSER_LOG_TOOL.network]}
      label="The page's requests"
      title="Network"
    >
      {requests.length === 0 ? (
        <Nothing>
          {notRunning
            ? "The browser isn't running, so no requests are logged yet."
            : "No requests."}
        </Nothing>
      ) : (
        <FoldedRows total={requests.length}>
          {(shown) => (
            <ul className="divide-y divide-border">
              {requests.slice(requests.length - shown).map((request) => {
                const wrong = requestFailed(request);
                const meta = [
                  hostOf(request.url),
                  request.resourceType,
                  sizeOf(request.size),
                  timeOf(request.durationMs),
                ].filter(Boolean);
                return (
                  <li
                    className={cn(
                      "flex min-w-0 flex-col gap-0.5 px-3 py-1.5",
                      wrong ? statusWash.destructive : undefined,
                    )}
                    data-failed={wrong ? "" : undefined}
                    key={request.id}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {request.method}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-xs"
                        title={request.url}
                      >
                        {pathOf(request.url)}
                      </span>
                      <StatusBadge request={request} />
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {meta.join(" · ")}
                    </span>
                    {request.failure ? (
                      <span className="break-words font-mono text-xs text-destructive">
                        {request.failure}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </FoldedRows>
      )}
      <Dropped count={dropped} what="request" />
    </LogFrame>
  );
}

function Headers({
  title,
  headers,
}: {
  title: string;
  headers: { name: string; value: string }[];
}) {
  if (headers.length === 0) return null;
  // A header can come more than once (Set-Cookie): each is keyed by what it says and how often that came before.
  const seen = new Map<string, number>();
  const keyed = headers.map((header) => {
    const said = `${header.name}:${header.value}`;
    const times = (seen.get(said) ?? 0) + 1;
    seen.set(said, times);
    return { ...header, key: `${said}#${times}` };
  });
  return (
    <div className="border-border border-t px-3 py-2">
      <h4 className="mb-1 font-medium text-muted-foreground text-xs">
        {title}
      </h4>
      <FoldedRows total={headers.length}>
        {(shown) => (
          <dl className="grid min-w-0 gap-y-0.5 font-mono text-xs leading-4">
            {keyed.slice(0, shown).map((header) => (
              <div className="min-w-0" key={header.key}>
                <dt className="inline text-muted-foreground">{`${header.name}: `}</dt>
                <dd className="inline break-all">{header.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </FoldedRows>
    </div>
  );
}

export function RequestCard({
  request,
}: {
  request: BrowserNetworkRequestDetail;
}) {
  return (
    <LogFrame
      aside={<StatusBadge request={request} />}
      icon={ICONS[BROWSER_LOG_TOOL.request]}
      label="One request"
      title={
        <span className="font-mono">
          <span className="text-muted-foreground">{request.method} </span>
          <span title={request.url}>{pathOf(request.url)}</span>
        </span>
      }
    >
      <p className="break-all px-3 py-2 font-mono text-xs text-muted-foreground leading-4">
        {request.url}
      </p>
      {request.failure ? (
        <p className="break-words border-border border-t px-3 py-1.5 font-mono text-xs text-destructive">
          {request.failure}
        </p>
      ) : null}
      <Headers headers={request.responseHeaders} title="Response headers" />
      <Headers headers={request.requestHeaders} title="Request headers" />
      {request.body ? (
        <div className="border-border border-t px-3 py-2">
          <h4 className="mb-1 font-medium text-muted-foreground text-xs">
            Response body
          </h4>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-4">
            {request.body.text}
          </pre>
          {request.body.truncated ? (
            <p className="mt-1 text-xs text-muted-foreground">
              Only the start of the body is shown.
            </p>
          ) : null}
        </div>
      ) : null}
    </LogFrame>
  );
}

/** What the line says after its words, from the answer. */
function summaryOf(tool: Tool, answer: unknown): string | undefined {
  if (tool === BROWSER_LOG_TOOL.console) {
    const read = consoleRead(answer);
    if (!read) return undefined;
    if (read.messages.length === 0)
      return read.notRunning ? "browser not running" : "nothing logged";
    const errors = read.messages.filter((m) => m.level === "error").length;
    const all = plural(read.messages.length, "message", "messages");
    return errors ? `${plural(errors, "error", "errors")}, ${all}` : all;
  }
  if (tool === BROWSER_LOG_TOOL.network) {
    const read = networkRead(answer);
    if (!read) return undefined;
    if (read.requests.length === 0)
      return read.notRunning ? "browser not running" : "no requests";
    const failed = read.requests.filter(requestFailed).length;
    const all = plural(read.requests.length, "request", "requests");
    return failed ? `${failed} failed of ${all}` : all;
  }
  const request = requestRead(answer);
  if (!request) return undefined;
  const status =
    typeof request.status === "number"
      ? String(request.status)
      : request.failure
        ? "failed"
        : "";
  return [`${request.method} ${pathOf(request.url)}`, status]
    .filter(Boolean)
    .join(" · ");
}

function cardOf(tool: Tool, answer: unknown): ReactNode {
  if (tool === BROWSER_LOG_TOOL.console) {
    const read = consoleRead(answer);
    return read ? <ConsoleCard {...read} /> : null;
  }
  if (tool === BROWSER_LOG_TOOL.network) {
    const read = networkRead(answer);
    return read ? <NetworkCard {...read} /> : null;
  }
  const request = requestRead(answer);
  return request ? <RequestCard request={request} /> : null;
}

/** One read of the browser's log, as a step line that opens to its card. */
export function BrowserLogStep({
  tool,
  result,
  status,
}: {
  tool: Tool;
  result: string | undefined;
  status: string;
}) {
  const finished = status === "complete" || result !== undefined;
  const outcome: Record<string, unknown> =
    (finished ? readOutcome(result) : null) ?? {};
  const refused = outcome.refused === true;
  const starting = outcome.ok === false && outcome.starting === true;
  const failed = outcome.ok === false && !refused && !starting;
  const label = ownToolLabel(tool, !finished) ?? WORDS[tool].attempt;
  const card = finished && outcome.ok === true ? cardOf(tool, outcome) : null;
  const detail =
    refused || failed
      ? outcomeForPerson(String(outcome.reason ?? ""))
      : finished
        ? summaryOf(tool, outcome)
        : undefined;
  return (
    <ToolLine
      attempted={WORDS[tool].attempt}
      bare
      failed={failed}
      failedLabel={WORDS[tool].didNot}
      icon={ICONS[tool]}
      label={label}
      notYet={starting}
      refused={refused}
      running={!finished}
      {...(detail ? { detail } : {})}
    >
      {card}
    </ToolLine>
  );
}
