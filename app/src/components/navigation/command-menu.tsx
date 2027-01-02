import { holdsWords } from "@openbot/shared/search-words";
import { useInfiniteQuery } from "@tanstack/react-query";
import { lazyRouteComponent, useNavigate } from "@tanstack/react-router";
import {
  type ComponentType,
  type KeyboardEvent,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { useBotPicks } from "@/components/agents/bot-typeahead";
import { IconMessage, IconPlus, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import { opensAsGroup } from "@/lib/channels/kind";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  channelListQueryOptions,
  channelSearchInfiniteQueryOptions,
  isChannelSearchable,
  newestRosterRows,
} from "@/lib/channels/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { useRedesign } from "@/lib/deployment/queries";
import {
  formatHotkey,
  getHotkey,
  type HotkeyId,
  hotkeyCombos,
  hotkeyWords,
} from "@/lib/hotkeys/hotkeys";
import { useHotkey } from "@/lib/hotkeys/use-hotkey";
import { loadFailure, loadFailureText } from "@/lib/load-failure";
import { isNavigationLink, useNavigationItems } from "@/lib/navigation";
import { readSettled } from "@/lib/settled-read";
import { cn } from "@/lib/utils";
import { searchMenuEscape } from "./search-menu-escape";
import { type SavedSearch, useSearchReturn } from "./search-return";

/*
 * THE NEW DESIGN'S SEARCH MENU LOADS ON ITS OWN. This palette is in every signed-in page, Settings'
 * and Admin's too, and the new design's menu brings opening a Bot's main chat, and with it the
 * conversation's cards (lib/main-chat/mutations.ts, lib/groups.ts): imported here, all of it was in
 * every page's first load, in today's design as well. So it is fetched once the new design is known
 * to be on, after the page has drawn, and is there by the time anybody presses Cmd/Ctrl+K
 * (TanStack Router's `lazyRouteComponent`: drawn at once once loaded, and `preload` to fetch it early).
 */
const SearchMenuBody = lazyRouteComponent(
  () => import("./search-menu"),
  "SearchMenuBody",
);

/**
 * The command palette: one box that opens any page, Bot or conversation, from anywhere signed in.
 *
 * NAVIGATION ONLY. Every result opens a page that already exists and does nothing on its own: a
 * Bot opens its profile, never a turn, and there is nothing here to delete, approve, send, run,
 * connect or sign in to. The pages are the navigation registry's own, so a page the person can't
 * open (Admin for a member, Memory in the personal edition) is never offered.
 *
 * Conversations are the five most recent until something is typed; from two characters on they are
 * the server's search of every conversation's name and recent messages (`channelSearch`), a page at
 * a time, never a download of the whole history.
 *
 * Bots are the same: the person's pinned Bots (or, with none pinned, the first five by name) until
 * something is typed, then the server's search of every Bot they can reach by name or subtitle,
 * eight at a time with More Bots for the next. Never the whole list of Bots.
 */

/* Opened from any skin's navigation and from Cmd/Ctrl+K, so the open state lives outside them all. */
let open = false;
/** The search Back returned to (search-return.ts), for the opening it reopens; gone when it closes. */
let returnedTo: SavedSearch | null = null;
const listeners = new Set<() => void>();
function setOpen(next: boolean, saved: SavedSearch | null = null) {
  open = next;
  returnedTo = next ? saved : null;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the menu. A frame's own entry calls this, after closing its mobile sidebar. */
export function openCommandMenu() {
  setOpen(true);
}

/*
 * What closes before the menu navigates. The phone sidebar is a sheet over the page: opened from
 * Cmd/Ctrl+K while it is out, the menu would otherwise leave it covering the page it just opened.
 */
const beforeNavigate = new Set<() => void>();
export function useBeforeCommandNavigate(handler: () => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const run = () => ref.current();
    beforeNavigate.add(run);
    return () => {
      beforeNavigate.delete(run);
    };
  }, []);
}

/**
 * The shortcut as keycaps, for a frame's "Command palette" entry: ⌘K on a Mac, Ctrl K elsewhere.
 * Hidden from a screen reader, which reads the entry's name; the shortcut is in `aria-keyshortcuts`.
 */
export function CommandMenuKeys({ className }: { className?: string }) {
  return <HotkeyKeys className={className} hotkey="command-menu" />;
}

/** Any app shortcut as keycaps, drawn as `CommandMenuKeys` draws ⌘K: ⌘B for the sidebar. */
export function HotkeyKeys({
  hotkey,
  className,
}: {
  hotkey: HotkeyId;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cn("flex gap-0.5", className)}>
      {formatHotkey(
        hotkeyCombos(getHotkey(hotkey))[0] ?? getHotkey(hotkey).combo,
      ).map((part) => (
        <kbd
          className="rounded border border-border bg-muted px-1 font-sans text-[10px] text-muted-foreground leading-4"
          key={part}
        >
          {part}
        </kbd>
      ))}
    </span>
  );
}

/** What `aria-keyshortcuts` says for the entry. */
export const COMMAND_MENU_KEYS = "Meta+K Control+K";

const RECENT = 5;
/** How many Bots a search shows before More Bots. */
const BOTS_FOUND = 8;
const SEARCH_DEBOUNCE_MS = 250;

type Result = {
  id: string;
  group: "Pages" | "Bots" | "Conversations";
  label: string;
  detail?: string;
  searchAliases?: readonly string[];
  icon: ComponentType<{ className?: string }>;
  go: () => void;
};

/** The one rule every search finds a name by (shared/search-words.ts). */
const matches = holdsWords;

/** What the sidebar calls a conversation. */
function conversationTitle(channel: ChannelSummary): string {
  return channel.summary || untitledLine(channel) || "New conversation";
}

/** The search text, settled for a moment, so a request isn't sent for every keystroke. */
function useDebounced(value: string, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export function CommandMenu() {
  const isOpen = useSyncExternalStore(subscribe, () => open);
  const redesign = useRedesign();
  const navigated = useRef(false);
  const saved = useSyncExternalStore(subscribe, () => returnedTo);
  // Closed when the signed-in layout goes, so it never reopens by itself later.
  useEffect(() => () => setOpen(false), []);
  useHotkey("command-menu", () => setOpen(!open));
  // The new design's menu, fetched once the page has drawn, so it opens at once.
  useEffect(() => {
    if (redesign) void SearchMenuBody.preload?.();
  }, [redesign]);
  // Back to a page a result was opened from: its search again, as it was left.
  useSearchReturn((search) => {
    if (redesign) setOpen(true, search);
  });
  return (
    <Dialog
      onOpenChange={(next, details) => {
        // The new design's search closes its filters first, then itself.
        if (
          !next &&
          details.reason === "escape-key" &&
          searchMenuEscape.current?.()
        )
          return;
        setOpen(next);
      }}
      open={isOpen}
    >
      {isOpen ? (
        redesign ? (
          // Only if it is pressed before its fetch is in: nothing, for that moment, not the page's own wait.
          <Suspense fallback={null}>
            <SearchMenuBody
              beforeNavigate={() => {
                for (const close of beforeNavigate) close();
              }}
              navigated={navigated}
              onClose={() => setOpen(false)}
              returnedTo={saved}
            />
          </Suspense>
        ) : (
          <CommandMenuBody onClose={() => setOpen(false)} />
        )
      ) : null}
    </Dialog>
  );
}

function CommandMenuBody({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  /** Set when a result is opened, so focus follows the new page rather than going back. */
  const navigated = useRef(false);
  const trimmed = query.trim();
  const searching = isChannelSearchable(trimmed);
  const settledText = useDebounced(trimmed, SEARCH_DEBOUNCE_MS);

  const navigation = useNavigationItems().filter(isNavigationLink);
  const redesign = useRedesign();
  const bots = useBotPicks({
    query: trimmed ? settledText : "",
    shownFor: trimmed,
    untyped: "pinned-or-first",
    limit: BOTS_FOUND,
    untypedLimit: RECENT,
  });
  const recent = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: !searching,
    // Never the oldest the sidebar holds after a long scroll down, offered as the most recent.
    select: newestRosterRows,
  });
  const search = useInfiniteQuery({
    ...channelSearchInfiniteQueryOptions(settledText),
    enabled: searching && isChannelSearchable(settledText),
  });
  // The debounce hasn't caught up with the box yet: the last answer is for different words.
  const searchSettling = searching && settledText !== trimmed;
  const listed = useListedBot();

  const go = (run: () => void) => () => {
    navigated.current = true;
    for (const close of beforeNavigate) close();
    onClose();
    run();
  };

  const pages: Result[] = [
    {
      id: "new-conversation",
      group: "Pages" as const,
      // New Subthread in the new design, as ⌘N is named in Settings (`hotkeyWords`).
      label: hotkeyWords(getHotkey("new-chat"), redesign).label,
      searchAliases: [],
      icon: IconPlus,
      go: go(() => void navigate({ to: "/channel/new" })),
    },
    ...navigation.map((item) => ({
      id: `page-${item.id}`,
      group: "Pages" as const,
      label: item.label,
      searchAliases: item.searchAliases,
      icon: item.icon,
      go: go(() => void navigate({ to: item.to })),
    })),
  ].filter(
    (result) =>
      !trimmed ||
      matches(result.label, trimmed) ||
      result.searchAliases?.some((alias) => matches(alias, trimmed)),
  );

  // The server's answer, or the last one narrowed to what is typed while the next is on its way.
  const botResults: Result[] = (bots.bots ?? []).map((bot) => ({
    id: `bot-${bot.id}`,
    group: "Bots" as const,
    label: bot.name,
    // Its subtitle, which a search also matches: "sales" finds a Bot whose subtitle is Sales.
    detail: bot.title || undefined,
    icon: ({ className }: { className?: string }) => (
      <span className={cn("contents", className)}>
        <AbstractAvatar
          finish={bot.finish}
          name={bot.name}
          seed={bot.avatarSeed}
          size={18}
        />
      </span>
    ),
    go: go(
      () =>
        void navigate({
          to: "/bots/$agentId",
          params: { agentId: bot.id },
        }),
    ),
  }));

  const channels: ChannelSummary[] = (
    searching
      ? searchSettling
        ? []
        : (search.data ?? [])
      : trimmed
        ? []
        : (recent.data ?? [])
  )
    // Never the coordinator's own conversation, in the new design (the one rule every list reads).
    .filter((channel) => listed.ready && listed.showsConversation(channel))
    .slice(0, searching ? undefined : RECENT);
  const conversationResults: Result[] = channels.map((channel) => ({
    id: `conversation-${channel.id}`,
    group: "Conversations" as const,
    label: conversationTitle(channel),
    detail: channel.name,
    icon: IconMessage,
    go: go(
      () =>
        void navigate({
          // Two or more Bots is a group conversation, as the sidebar opens it.
          to: opensAsGroup(channel)
            ? "/group/$channelId"
            : "/channel/$channelId",
          params: { channelId: channel.id },
        }),
    ),
  }));

  const results = [...pages, ...botResults, ...conversationResults];
  /* No page, Bot or conversation has the words, once every search has answered for them. */
  const nothingMatches =
    !results.length &&
    trimmed.length > 1 &&
    bots.bots !== undefined &&
    !bots.stale &&
    !bots.error &&
    (!searching || (!searchSettling && search.isSuccess));
  const shown = Math.min(active, Math.max(0, results.length - 1));
  const activeResult = results[shown];

  // Back to the top whenever the words change, so Enter opens the best match.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on the query alone.
  useEffect(() => setActive(0), [trimmed]);
  // The active row stays in view as the arrows move it.
  useEffect(() => {
    if (!activeResult) return;
    document
      .getElementById(`${id}-${activeResult.id}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeResult, id]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An input method's Enter picks a character; it isn't this menu's.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(results.length ? (shown + 1) % results.length : 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(
        results.length ? (shown - 1 + results.length) % results.length : 0,
      );
    } else if (event.key === "Home" && results.length) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && results.length) {
      event.preventDefault();
      setActive(results.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      activeResult?.go();
    }
  };

  const searchPending =
    searching && (searchSettling || !readSettled(search) || search.isFetching);
  const searchFailed = searching && !searchSettling && search.isError;
  const status = !searching
    ? trimmed.length === 1
      ? "Type at least 2 characters to search conversations."
      : `${results.length} ${results.length === 1 ? "result" : "results"}`
    : searchPending && !conversationResults.length
      ? "Searching conversations…"
      : searchFailed
        ? loadFailureText(search.error, "Couldn't search conversations.")
        : `${results.length} ${results.length === 1 ? "result" : "results"}`;

  const groups = (["Pages", "Bots", "Conversations"] as const)
    .map((group) => ({
      group,
      items: results.filter((result) => result.group === group),
    }))
    .filter(({ items }) => items.length > 0);

  return (
    // No entrance and no backdrop fade: the command menu is opened from the keyboard many times a
    // day, and anything that eases in on a shortcut reads as the app being slow.
    <DialogContent
      className="top-[12svh] max-h-[76svh] translate-y-0 gap-0 overflow-hidden p-0 transition-none sm:max-w-xl"
      overlayClassName="transition-none"
      finalFocus={() => !navigated.current}
      showCloseButton={false}
    >
      <DialogTitle className="sr-only">Command palette</DialogTitle>
      <DialogDescription className="sr-only">
        Open a page, a Bot or a conversation. Conversations are searched by
        their names and recent messages.
      </DialogDescription>
      {/*
       * The search box drawn as the palette's top band rather than a field: no border but the line
       * under it, no ring, the icon 12px in and the words 8px after it.
       */}
      <SearchInput
        aria-activedescendant={
          activeResult ? `${id}-${activeResult.id}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-expanded="true"
        aria-label="Search pages, Bots and conversations"
        autoComplete="off"
        className="h-auto shrink-0 rounded-none border-x-0 border-t-0 border-border bg-transparent pr-1.5 hover:border-border has-[[data-slot=input-group-control]:focus-visible]:border-border has-[[data-slot=input-group-control]:focus-visible]:ring-0 [&>input]:h-12"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search pages, Bots and conversations"
        role="combobox"
        spellCheck={false}
        value={query}
      >
        <InputGroupAddon className="pr-0.5 pl-3">
          <IconSearch aria-hidden="true" />
        </InputGroupAddon>
      </SearchInput>
      {/* Said once per change, never per row. */}
      <p aria-live="polite" className="sr-only" role="status">
        {status}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <div aria-label="Results" id={`${id}-list`} role="listbox">
          {groups.map(({ group, items }) => (
            // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox, as ARIA spells it.
            <div
              aria-labelledby={`${id}-${group}`}
              className="mb-2 last:mb-0"
              key={group}
              role="group"
            >
              <div
                className="px-2 pt-1 pb-1.5 font-medium text-muted-foreground text-xs"
                id={`${id}-${group}`}
                role="presentation"
              >
                {group}
              </div>
              {items.map((result) => {
                const Icon = result.icon;
                const isActive = result === activeResult;
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the box; the box names the active option.
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the box's arrows and Enter are the keyboard path.
                  <div
                    aria-selected={isActive}
                    className={cn(
                      "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm",
                      isActive ? "bg-muted text-foreground" : "text-foreground",
                    )}
                    id={`${id}-${result.id}`}
                    key={result.id}
                    onClick={result.go}
                    onMouseMove={() => {
                      if (!isActive) setActive(results.indexOf(result));
                    }}
                    role="option"
                  >
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {result.label}
                    </span>
                    {result.detail ? (
                      <span className="max-w-[40%] shrink-0 truncate text-muted-foreground text-xs">
                        {result.detail}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {/* Outside the list: a button is not an option. */}
        <BotsNote
          failed={bots.error && !bots.bots ? bots.error : null}
          hasMore={bots.hasMore}
          loadingMore={bots.loadingMore}
          onLoadMore={bots.loadMore}
          onRetry={bots.retry}
        />
        {/* Outside the list: a button is not an option. The pages and Bots stay whatever this says. */}
        <ConversationsNote
          failed={searchFailed ? search.error : null}
          hasMore={searching && !searchSettling && search.hasNextPage}
          loadingMore={search.isFetchingNextPage}
          none={
            searching &&
            !searchSettling &&
            search.isSuccess &&
            !conversationResults.length &&
            !nothingMatches
          }
          onLoadMore={() => void search.fetchNextPage()}
          onRetry={() => void search.refetch()}
          pending={searchPending && !conversationResults.length}
          shortQuery={trimmed.length > 0 && !searching}
        />
        {nothingMatches ? (
          <p className="px-2 py-6 text-center text-muted-foreground text-sm">
            {`Nothing matches “${trimmed}”. Try other words.`}
          </p>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2 border-border border-t px-3 py-2 text-muted-foreground text-xs">
        <span>Searches conversation names and recent messages.</span>
        <span className="hidden gap-1 sm:flex">
          <kbd className="rounded border bg-muted px-1 font-sans">↑↓</kbd>
          <kbd className="rounded border bg-muted px-1 font-sans">Enter</kbd>
          <kbd className="rounded border bg-muted px-1 font-sans">Esc</kbd>
        </span>
      </div>
    </DialogContent>
  );
}

/** What the Bots group says when its search failed, or when more Bots match than it shows. */
function BotsNote({
  failed,
  hasMore,
  loadingMore,
  onRetry,
  onLoadMore,
}: {
  failed: unknown;
  hasMore: boolean;
  loadingMore: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  if (failed)
    return (
      <div className="flex items-center justify-between gap-2 px-2 py-1.5">
        <p className="text-destructive text-sm">
          {loadFailure(failed, "Couldn't search your Bots.")}
        </p>
        <Button onClick={onRetry} size="sm" type="button" variant="outline">
          Retry
        </Button>
      </div>
    );
  if (hasMore)
    return (
      <div className="px-2 py-1">
        <Button
          disabled={loadingMore}
          onClick={onLoadMore}
          size="sm"
          type="button"
          variant="ghost"
        >
          {loadingMore ? "Loading…" : "More Bots"}
        </Button>
      </div>
    );
  return null;
}

/** What the Conversations group says when it has no rows to show, or more to load. */
function ConversationsNote({
  pending,
  failed,
  none,
  shortQuery,
  hasMore,
  loadingMore,
  onRetry,
  onLoadMore,
}: {
  pending: boolean;
  /** Why the search failed, when it did. */
  failed: unknown;
  none: boolean;
  shortQuery: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  const line = "px-2 py-1.5 text-muted-foreground text-sm";
  if (shortQuery)
    return (
      <p className={line}>
        Type at least 2 characters to search conversations.
      </p>
    );
  if (pending) return <p className={line}>Searching conversations…</p>;
  if (failed)
    return (
      <div className="flex items-center justify-between gap-2 px-2 py-1.5">
        <p className="text-destructive text-sm">
          {loadFailure(failed, "Couldn't search conversations.")}
        </p>
        <Button onClick={onRetry} size="sm" type="button" variant="outline">
          Retry
        </Button>
      </div>
    );
  if (none) return <p className={line}>No conversations match.</p>;
  if (hasMore)
    return (
      <div className="px-2 py-1">
        <Button
          disabled={loadingMore}
          onClick={onLoadMore}
          size="sm"
          type="button"
          variant="ghost"
        >
          {loadingMore ? "Loading…" : "Load more results"}
        </Button>
      </div>
    );
  return null;
}
