import { useQuery } from "@tanstack/react-query";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  IconAlertOctagon,
  IconAlertTriangle,
  IconBan,
  IconCode,
  IconInfoCircle,
  IconNetwork,
  IconTerminal2,
  IconX,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { statusWash } from "@/components/ui/status-tint";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  clampDevToolsHeight,
  DEV_TOOLS_MIN_HEIGHT,
  DEV_TOOLS_STEP,
  devToolsMaxHeight,
  keepDevToolsHeight,
  storedDevToolsHeight,
} from "@/lib/bot-browser/dev-tools-height";
import {
  type BotBrowserConsoleMessage,
  type BotBrowserNetworkRequest,
  botBrowserConsoleQueryOptions,
  botBrowserNetworkQueryOptions,
  botBrowserNetworkRequestQueryOptions,
  pending,
} from "@/lib/bot-browser/queries";
import { loadFailure } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

/*
 * DEVELOPER TOOLS IN A BOT'S BROWSER: what the page in the tab shown wrote to its console and the requests it made,
 * in a panel under the Bot's screen, as a desktop browser docks its own developer tools under the page (Chrome,
 * Cursor's and Devin's browsers, Browserbase's inspector). Reading needs no control: whoever may watch the screen may
 * read what the page is doing. The log is the computer's, kept per tab in memory (agent-computer), and every Bot reads
 * the same one with its own tools.
 *
 * Controls in here work while the Bot drives, so the panel sits above the layer that offers control over the window
 * (`ABOVE_THE_OFFER` in computer-view.tsx).
 */

/** Developer tools, at the end of the Bot browser's address bar: opens and closes the panel. */
export function DevToolsButton({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      aria-label="Developer tools"
      aria-pressed={open}
      // Above the layer that offers control: reading the log needs no control.
      className={cn("relative z-20", open && "bg-muted text-foreground")}
      onClick={onToggle}
      size="icon-sm"
      title="Developer tools"
      variant="ghost"
    >
      <IconCode />
    </Button>
  );
}

/**
 * The panel under the Bot's screen: Console and Network for the tab shown (`tabId`), or a line saying nothing is open.
 * As tall as the person drags its top edge (`HeightEdge`), kept for them; the window fits itself around it
 * (`useFittedWidth` counts it with the bars), so the page shrinks to make room rather than the panel covering it.
 */
export function DevToolsPanel({
  botId,
  tabId,
  onClose,
}: {
  botId: string;
  tabId: string | undefined;
  onClose: () => void;
}) {
  const person = useQuery(currentUserQueryOptions()).data?.id;
  const windowHeight = useWindowHeight();
  const [dragged, setDragged] = useState<number | null>(null);
  const height = clampDevToolsHeight(
    dragged ?? storedDevToolsHeight(person),
    windowHeight,
  );
  return (
    <section
      aria-label="Developer tools"
      className="relative z-20 flex shrink-0 flex-col bg-background"
      style={{ height }}
    >
      <HeightEdge
        height={height}
        max={devToolsMaxHeight(windowHeight)}
        onChange={(next) => setDragged(clampDevToolsHeight(next, windowHeight))}
        onDone={(next) =>
          keepDevToolsHeight(person, clampDevToolsHeight(next, windowHeight))
        }
      />
      <Tabs className="min-h-0 flex-1 gap-0" defaultValue="console">
        <div className="flex items-center gap-2 border-border border-b px-2 py-1">
          <TabsList variant="line">
            <TabsTrigger value="console">Console</TabsTrigger>
            <TabsTrigger value="network">Network</TabsTrigger>
          </TabsList>
          <span className="flex-1" />
          <Button
            aria-label="Close developer tools"
            onClick={onClose}
            size="icon-xs"
            variant="ghost"
          >
            <IconX />
          </Button>
        </div>
        <TabsContent
          className="flex min-h-0 flex-col rounded-none"
          value="console"
        >
          {tabId ? (
            // Each tab has its own log, as each tab has its own DevTools: a new tab starts the view again.
            <ConsoleView botId={botId} key={tabId} tabId={tabId} />
          ) : (
            <NothingOpen />
          )}
        </TabsContent>
        <TabsContent
          className="flex min-h-0 flex-col rounded-none"
          value="network"
        >
          {tabId ? (
            <NetworkView botId={botId} key={tabId} tabId={tabId} />
          ) : (
            <NothingOpen />
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

/** Tailwind's `max-sm`, the window under which the network list drops its Type and Size columns. */
const SMALL_WINDOW = "(width < 40rem)";

/** Whether the window is under `sm`, read again as it changes. */
function useSmallWindow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(SMALL_WINDOW);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => window.matchMedia(SMALL_WINDOW).matches,
    () => false,
  );
}

/** The window's height, read again as it changes, which is what the panel's tallest is a share of. */
function useWindowHeight(): number {
  const [height, setHeight] = useState(() =>
    typeof window === "undefined" ? 800 : window.innerHeight,
  );
  useEffect(() => {
    const resized = () => setHeight(window.innerHeight);
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  return height;
}

/**
 * The panel's top edge, dragged to make it taller or shorter, as Chrome's docked DevTools and Cursor's panel are. A
 * window splitter as WAI-ARIA has it (https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/): a separator the
 * keyboard reaches, whose value is the panel's height, Up and Down to move it a step, Home and End for the shortest
 * and the tallest. Drawn as the app's resizable handle is (`components/ui/resizable.tsx`): a hairline, a wider band to
 * grab, the solid focus ring.
 *
 * Not that primitive itself: react-resizable-panels shares out a space of a fixed size between panels, and here the
 * window has none. Its page keeps the Bot's screen's shape, and the window grows and shrinks around the page and the
 * panel (`useFittedWidth`), so the panel's height is a length of its own.
 */
function HeightEdge({
  height,
  max,
  onChange,
  onDone,
}: {
  height: number;
  max: number;
  onChange: (height: number) => void;
  onDone: (height: number) => void;
}) {
  const drag = useRef<{ y: number; height: number; last: number } | null>(null);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator is the window splitter pattern; <hr> takes no focus or value.
    <div
      aria-label="Resize developer tools"
      aria-orientation="horizontal"
      aria-valuemax={max}
      aria-valuemin={DEV_TOOLS_MIN_HEIGHT}
      aria-valuenow={height}
      className="relative z-10 h-(--hairline) w-full shrink-0 cursor-row-resize touch-none bg-border outline-hidden after:absolute after:inset-x-0 after:top-1/2 after:h-2 after:-translate-y-1/2 focus-visible:ring-3 focus-visible:ring-ring"
      data-slot="resizable-handle"
      onKeyDown={(event) => {
        const next = {
          ArrowUp: height + DEV_TOOLS_STEP,
          ArrowDown: height - DEV_TOOLS_STEP,
          Home: DEV_TOOLS_MIN_HEIGHT,
          End: max,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onChange(next);
        onDone(next);
      }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, height, last: height };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        // Up makes it taller: the edge is the panel's top.
        start.last = start.height + (start.y - event.clientY);
        onChange(start.last);
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        if (start) onDone(start.last);
      }}
      role="separator"
      tabIndex={0}
    />
  );
}

function NothingOpen() {
  return (
    <PanelEmpty
      icon={<IconCode />}
      title="Nothing is open"
      description="Open a page in the Bot's browser to see what it does."
    />
  );
}

/** An empty state sized for the panel: `PageEmpty`'s look, without its border, in a short space. */
function PanelEmpty({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <Empty className="gap-2 p-4">
      <EmptyHeader className="gap-1">
        <EmptyMedia className="mb-1" variant="icon">
          {icon}
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** A refusal of the log's read, over what was read before it, which stays. */
function ReadFailure({ error, own }: { error: Error | null; own: string }) {
  if (!error) return null;
  return (
    <p
      className="border-border border-b px-3 py-1.5 text-destructive text-sm"
      role="alert"
    >
      {loadFailure(error, own)}
    </p>
  );
}

/** The panel's own toolbar row, above a tab's list. */
const TOOLBAR = "flex items-center gap-2 border-border border-b px-2 py-1";

/** The list's scroller, following the newest while the person is at the bottom of it, as a console does. */
function useFollowBottom(count: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new entry is what moves it.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [count]);
  return {
    ref: scroller,
    onScroll: () => {
      const element = scroller.current;
      if (!element) return;
      atBottom.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < 8;
    },
  };
}

/** Which console levels the person shows, Chrome's way: Info is the page's log and info lines together. */
type LevelChoice = "all" | "error" | "warning" | "info" | "debug";
const LEVEL_NAMES: Record<LevelChoice, string> = {
  all: "All levels",
  error: "Errors",
  warning: "Warnings",
  info: "Info",
  debug: "Debug",
};
const LEVEL_CHOICES = Object.keys(LEVEL_NAMES) as LevelChoice[];

/** A level the API may add later reads as log, as the spec says. */
function levelOf(
  message: BotBrowserConsoleMessage,
): "log" | "info" | "warning" | "error" | "debug" {
  const level = message.level;
  return level === "info" ||
    level === "warning" ||
    level === "error" ||
    level === "debug"
    ? level
    : "log";
}

function shows(choice: LevelChoice, message: BotBrowserConsoleMessage) {
  const level = levelOf(message);
  if (choice === "all") return true;
  if (choice === "info") return level === "info" || level === "log";
  return level === choice;
}

/** The entries after the one the person cleared at: all of them when it has left the log. */
function afterCleared<T extends { id: string }>(
  entries: readonly T[],
  clearedAt: string | null,
): readonly T[] {
  if (!clearedAt) return entries;
  const at = entries.findIndex((entry) => entry.id === clearedAt);
  return at === -1 ? entries : entries.slice(at + 1);
}

function ConsoleView({ botId, tabId }: { botId: string; tabId: string }) {
  const log = useQuery(botBrowserConsoleQueryOptions(botId, tabId));
  const [choice, setChoice] = useState<LevelChoice>("all");
  // Clear empties the view, not the page's console: the log is the Bot's too, and its tools still read it.
  const [clearedAt, setClearedAt] = useState<string | null>(null);
  const entries = afterCleared(log.data ?? [], clearedAt).filter((message) =>
    shows(choice, message),
  );
  const follow = useFollowBottom(entries.length);
  return (
    <>
      <div className={TOOLBAR}>
        <Select
          onValueChange={(value) => {
            const next = LEVEL_CHOICES.find((known) => known === value);
            if (next) setChoice(next);
          }}
          value={choice}
        >
          <SelectTrigger aria-label="Level" size="sm">
            <SelectValue>{LEVEL_NAMES[choice]}</SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {LEVEL_CHOICES.map((level) => (
              <SelectItem key={level} value={level}>
                {LEVEL_NAMES[level]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="flex-1" />
        <Button
          disabled={!log.data?.length}
          onClick={() => setClearedAt(log.data?.at(-1)?.id ?? null)}
          size="sm"
          title="Clear the console here. The page keeps its own."
          variant="ghost"
        >
          <IconBan data-icon="inline-start" />
          Clear
        </Button>
      </div>
      <ReadFailure error={log.error} own="Couldn't read the console." />
      {log.isPending ? null : entries.length === 0 ? (
        (log.data?.length ?? 0) > 0 && choice !== "all" ? (
          <PanelEmpty
            icon={<IconTerminal2 />}
            title="Nothing at this level"
            description="Choose another level to see more."
          />
        ) : (
          <PanelEmpty
            icon={<IconTerminal2 />}
            title="No console messages"
            description="What the page writes to its console shows here."
          />
        )
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={follow.onScroll}
          ref={follow.ref}
        >
          <ol aria-label="Console messages" className="divide-y divide-border">
            {entries.map((message) => (
              <ConsoleRow key={message.id} message={message} />
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

const LEVEL_WORDS = {
  log: "Log",
  info: "Info",
  warning: "Warning",
  error: "Error",
  debug: "Debug",
} as const;

function ConsoleRow({ message }: { message: BotBrowserConsoleMessage }) {
  const level = levelOf(message);
  const source = message.url
    ? `${fileOf(message.url)}${message.line ? `:${message.line}` : ""}`
    : null;
  return (
    <li
      className={cn(
        "flex items-start gap-2 px-3 py-1.5 font-mono text-xs",
        level === "error" && statusWash.destructive,
        level === "warning" && statusWash.warning,
        level === "debug" && "text-muted-foreground",
      )}
      data-level={level}
    >
      <LevelMark level={level} />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
        {message.text}
      </span>
      {source ? (
        <span
          className="max-w-40 shrink-0 truncate text-muted-foreground"
          title={message.url ?? undefined}
        >
          {source}
        </span>
      ) : null}
    </li>
  );
}

/** A level's mark: the scheme's meaning colors on the icon, with the level's word for a screen reader. */
function LevelMark({ level }: { level: keyof typeof LEVEL_WORDS }) {
  const words = <span className="sr-only">{LEVEL_WORDS[level]}</span>;
  if (level === "error")
    return (
      <span className="mt-px flex shrink-0 text-destructive">
        <IconAlertOctagon aria-hidden="true" className="size-3.5" />
        {words}
      </span>
    );
  if (level === "warning")
    return (
      <span className="mt-px flex shrink-0 text-warning">
        <IconAlertTriangle aria-hidden="true" className="size-3.5" />
        {words}
      </span>
    );
  if (level === "info")
    return (
      <span className="mt-px flex shrink-0 text-muted-foreground">
        <IconInfoCircle aria-hidden="true" className="size-3.5" />
        {words}
      </span>
    );
  // Log and debug lines carry no mark, as Chrome draws them; the space keeps the text in one column.
  return <span className="flex w-3.5 shrink-0">{words}</span>;
}

/** The last part of a script's address, which is what a console names a line by. */
function fileOf(url: string): string {
  try {
    const parsed = new URL(url);
    // The page's own script, at an address ending in a folder, is "(index)", as Chrome's console names it.
    if (parsed.pathname.endsWith("/")) return "(index)";
    return parsed.pathname.split("/").at(-1) || parsed.host;
  } catch {
    return url;
  }
}

/** Where a request went, as a network panel names it: its path and query, or the whole address when it has none. */
function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return url;
  }
}

/** Whether a request failed: no answer at all, or an answer of 400 or more. */
function failed(request: BotBrowserNetworkRequest): boolean {
  return Boolean(request.failure) || (request.status ?? 0) >= 400;
}

export function sizeInWords(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "";
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function timeInWords(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function NetworkView({ botId, tabId }: { botId: string; tabId: string }) {
  const log = useQuery(botBrowserNetworkQueryOptions(botId, tabId));
  const [failedOnly, setFailedOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const failedOnlyId = useId();
  const requests = (log.data ?? []).filter(
    (request) => !failedOnly || failed(request),
  );
  // A request opened that has since left the log closes with it.
  useEffect(() => {
    if (open && !log.data?.some((request) => request.id === open))
      setOpen(null);
  }, [open, log.data]);
  return (
    <>
      <div className={TOOLBAR}>
        <div className="flex h-7 items-center gap-2 px-1">
          <Checkbox
            checked={failedOnly}
            id={failedOnlyId}
            onCheckedChange={(checked) => setFailedOnly(checked === true)}
          />
          <Label className="font-normal text-sm" htmlFor={failedOnlyId}>
            Failed only
          </Label>
        </div>
      </div>
      <ReadFailure
        error={log.error}
        own="Couldn't read the network requests."
      />
      {log.isPending ? null : requests.length === 0 ? (
        failedOnly && (log.data?.length ?? 0) > 0 ? (
          <PanelEmpty
            icon={<IconNetwork />}
            title="No failed requests"
            description="Every request the page made got an answer."
          />
        ) : (
          <PanelEmpty
            icon={<IconNetwork />}
            title="No requests"
            description="The requests the page makes show here."
          />
        )
      ) : (
        <Table
          aria-label="Network requests"
          className="table-fixed"
          containerClassName="min-h-0 flex-1"
        >
          <TableHeader>
            <TableRow>
              <TableHead className="h-8 w-16">Method</TableHead>
              <TableHead className="h-8">Path</TableHead>
              <TableHead className="h-8 w-20">Status</TableHead>
              <TableHead className="h-8 w-24 max-sm:hidden">Type</TableHead>
              <TableHead className="h-8 w-20 text-right max-sm:hidden">
                Size
              </TableHead>
              <TableHead className="h-8 w-20 text-right">Time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {requests.map((request) => (
              <NetworkRow
                botId={botId}
                key={request.id}
                onToggle={() =>
                  setOpen((current) =>
                    current === request.id ? null : request.id,
                  )
                }
                open={open === request.id}
                request={request}
              />
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function NetworkRow({
  botId,
  request,
  open,
  onToggle,
}: {
  botId: string;
  request: BotBrowserNetworkRequest;
  open: boolean;
  onToggle: () => void;
}) {
  const detailId = useId();
  const row = useRef<HTMLTableRowElement>(null);
  const detail = useRef<HTMLTableCellElement>(null);
  const small = useSmallWindow();
  const bad = failed(request);
  const path = pathOf(request.url);
  /*
   * Opened, the row goes to the top of the list, just under its headings, with its detail under it: a request's
   * headers run longer than the panel, and the row they belong to scrolled out of sight under them. The detail is at
   * least as tall as the list below the row from the start, so the row can reach the top before the headers have
   * arrived to make the list that long.
   */
  useLayoutEffect(() => {
    const element = row.current;
    if (!open || !element) return;
    const scroller = element.closest<HTMLElement>(
      '[data-slot="table-container"]',
    );
    if (!scroller) return;
    const headings = scroller.querySelector("thead")?.offsetHeight ?? 0;
    if (detail.current)
      // A table cell's height is the least it is drawn at (CSS 2, 17.5.3); min-height means nothing to one.
      detail.current.style.height = `${Math.max(0, scroller.clientHeight - headings - element.offsetHeight)}px`;
    scroller.scrollTop = element.offsetTop - headings;
  }, [open]);
  return (
    <>
      <TableRow
        className={cn(
          "cursor-default font-mono text-xs",
          bad && statusWash.destructive,
          open && "bg-muted",
        )}
        data-failed={bad || undefined}
        onClick={onToggle}
        ref={row}
      >
        <TableCell className="py-1.5">{request.method}</TableCell>
        <TableCell className="py-1.5">
          <button
            aria-controls={open ? detailId : undefined}
            aria-expanded={open}
            className="block w-full truncate rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring"
            onClick={(event) => {
              // The row hears the click too; one toggle is the press.
              event.stopPropagation();
              onToggle();
            }}
            title={request.url}
            type="button"
          >
            {path}
          </button>
        </TableCell>
        <TableCell
          className={cn(
            "truncate py-1.5",
            bad
              ? "text-destructive"
              : pending(request) && "text-muted-foreground",
          )}
          title={request.failure ?? undefined}
        >
          {request.failure
            ? "Failed"
            : request.status === null || request.status === undefined
              ? "Pending"
              : request.status}
        </TableCell>
        <TableCell className="truncate py-1.5 text-muted-foreground max-sm:hidden">
          {request.resourceType}
        </TableCell>
        <TableCell className="py-1.5 text-right text-muted-foreground max-sm:hidden">
          {sizeInWords(request.size)}
        </TableCell>
        <TableCell className="py-1.5 text-right text-muted-foreground">
          {timeInWords(request.durationMs)}
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow className="hover:bg-transparent">
          <TableCell
            className="p-0"
            // Every column drawn: Type and Size are not under `sm`, and a span past the columns there are makes up
            // columns of its own, which squeezed the headings to the left on a phone.
            colSpan={small ? 4 : 6}
            id={detailId}
            ref={detail}
          >
            <RequestDetail botId={botId} request={request} />
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/** A name and its value, the names in one column across every list in a request's detail, as DevTools lines them up. */
const DETAIL_GRID = "grid grid-cols-3 gap-x-3 gap-y-0.5";

/** One request opened under its row: where it went, how it ended, its headers, and its body when asked for. */
function RequestDetail({
  botId,
  request,
}: {
  botId: string;
  request: BotBrowserNetworkRequest;
}) {
  const [withBody, setWithBody] = useState(false);
  const detail = useQuery({
    ...botBrowserNetworkRequestQueryOptions(botId, request.id, withBody),
    // The headers stay on screen while the body is read: they are the same request's.
    placeholderData: (previous) => previous,
  });
  const shown = detail.data;
  const bodyRead = withBody && detail.data && !detail.isPlaceholderData;
  return (
    <div className="flex flex-col gap-3 bg-background px-3 py-3 text-xs">
      <dl className={DETAIL_GRID}>
        <dt className="truncate text-muted-foreground">Address</dt>
        <dd className="col-span-2 break-all font-mono">{request.url}</dd>
        {request.failure ? (
          <>
            <dt className="truncate text-muted-foreground">Failed</dt>
            <dd className="col-span-2 break-all font-mono text-destructive">
              {request.failure}
            </dd>
          </>
        ) : null}
        {request.mimeType ? (
          <>
            <dt className="truncate text-muted-foreground">Type</dt>
            <dd className="col-span-2 font-mono">{request.mimeType}</dd>
          </>
        ) : null}
      </dl>
      {detail.error && !shown ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(detail.error, "Couldn't read that request.")}
        </p>
      ) : null}
      {shown ? (
        <>
          <Headers title="Response headers" headers={shown.responseHeaders} />
          <Headers title="Request headers" headers={shown.requestHeaders} />
          {bodyRead && detail.data ? (
            <section aria-label="Response body" className="flex flex-col gap-1">
              <h4 className="font-medium text-foreground text-xs">
                Response body
              </h4>
              {detail.data.body ? (
                <>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono">
                    {detail.data.body.text}
                  </pre>
                  {detail.data.body.truncated ? (
                    <p className="text-muted-foreground">
                      Only the start of the body is shown.
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground">
                  There's no text body to show.
                </p>
              )}
            </section>
          ) : (
            <div>
              <Button
                disabled={withBody && !detail.error}
                onClick={() => {
                  if (withBody) void detail.refetch();
                  setWithBody(true);
                }}
                size="sm"
                variant="outline"
              >
                {withBody && !detail.error
                  ? "Reading the body…"
                  : "Show response body"}
              </Button>
            </div>
          )}
          {withBody && detail.error ? (
            <p className="text-destructive text-sm" role="alert">
              {loadFailure(detail.error, "Couldn't read the body.")}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Headers({
  title,
  headers,
}: {
  title: string;
  headers: readonly { name: string; value: string }[];
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h4 className="font-medium text-foreground text-xs">{title}</h4>
      {headers.length === 0 ? (
        <p className="text-muted-foreground">None.</p>
      ) : (
        <dl className={cn(DETAIL_GRID, "font-mono")}>
          {headers.map((header, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a header can be sent more than once under one name, with the same value; the list never reorders.
            <div className="contents" key={`${header.name}-${index}`}>
              <dt className="truncate text-muted-foreground">{header.name}</dt>
              <dd className="col-span-2 break-all">{header.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
