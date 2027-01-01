import { formatDate } from "@openbot/shared/time-text";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  IconBrain,
  IconPlus,
  IconSearch,
  IconStickyNote,
} from "@/components/icons";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { CommandRow } from "@/components/settings/command-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useFocusBand } from "@/hooks/use-focus-band";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  importedFrom,
  MEMORY_SEARCH_MAX,
  type MemoryRecord,
  type MemorySource,
  memoryPagesQueryOptions,
  memorySourcesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { queryClient } from "@/query-client";

/**
 * A fact the person tells their Bots directly. It reaches every one of them.
 *
 * The page's one primary verb, so it is a button for `PageShell`'s `action` that opens a dialog,
 * rather than a form standing above the list somebody came to read.
 */
export function RememberFact({
  variant = "page",
}: {
  /**
   * `page` for `PageShell`'s `action`; a skin that draws its own header passes `ghost`; the new
   * design's Memory draws it as a row under the facts (`row`), as its other command, Import facts.
   */
  variant?: "page" | "ghost" | "row";
} = {}) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const formId = useId();
  const remember = useMutation(createMemoryMutationOptions(queryClient));
  // Opening starts clean: no draft or failure left from an earlier attempt.
  const start = () => {
    setContent("");
    remember.reset();
    setOpen(true);
  };
  return (
    <>
      {variant === "page" ? (
        <PageAddButton onClick={start}>Add fact</PageAddButton>
      ) : variant === "row" ? (
        <CommandRow icon={IconPlus} onClick={start} row="add-fact">
          Add fact
        </CommandRow>
      ) : (
        <Button onClick={start} size="sm" variant="ghost">
          <IconPlus />
          Add fact
        </Button>
      )}
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add fact</DialogTitle>
            <DialogDescription>All your Bots will know it.</DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                remember.mutate(content, {
                  onSuccess: () => {
                    setContent("");
                    setOpen(false);
                  },
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-content`}>
                  Something you want your Bots to know
                </FieldLabel>
                <Textarea
                  id={`${formId}-content`}
                  required
                  maxLength={6000}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="I prefer meetings in the morning."
                />
              </Field>
            </form>
            {remember.error ? (
              <p role="alert" className="text-destructive text-sm">
                {failureSaid(remember.error)}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setOpen(false)} size="sm" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={remember.isPending || !content.trim()}
              form={formId}
              size="sm"
              type="submit"
            >
              Remember
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Everything the person's Bots remember about them, with who formed each memory. `action` and
 * `description` belong to the section, since the page heading above it is the whole Plugins screen.
 *
 * A PAGE AT A TIME, HOWEVER MANY THERE ARE. The first page shows as soon as it is read, and the next
 * is read as the person nears the end of the list (an observer on the row after the last), with a
 * button for the same where there is no observer. Once the list is long, only the rows near the
 * screen are drawn (`MemoryRows`), so thousands of memories scroll as easily as fifty.
 *
 * The search asks the server, so it finds a memory that isn't read yet, as ChatGPT's memory search
 * does: filtering what already arrived would search only the first page.
 */
export function MemoryList({
  action,
  after,
  description,
}: {
  action?: ReactNode;
  /**
   * Rows right under the facts, read as the same list (the new design's Add fact and Import facts),
   * there whether or not there are facts.
   */
  after?: ReactNode;
  description?: ReactNode;
} = {}) {
  const [typed, setTyped] = useState("");
  // Debounced, so typing a word is one request, not one per keystroke.
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const list = useInfiniteQuery(memoryPagesQueryOptions(search));
  const agents = useQuery(agentListQueryOptions());
  // Which Bot's source read in each imported memory, and so where that source is turned off.
  const sources = useQuery(memorySourcesQueryOptions());
  const botName = (id: string | null) =>
    agents.data?.find((agent) => agent.id === id)?.name ?? "your Bot";
  // Once each: a memory changed between two pages can be on both, and is drawn where it was first.
  const memories = useMemo(() => {
    const seen = new Set<string>();
    return (list.data?.pages ?? [])
      .flatMap((page) => page.memories)
      .filter((memory) => !seen.has(memory.id) && seen.add(memory.id));
  }, [list.data]);
  const {
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = list;
  /*
   * A page can come back with nothing on it and more after it: the server stopped looking for this
   * time (most of what it read was already listed, or a search matched little). Read on by itself
   * until something shows or the list ends, so "No matches" is only said at the end.
   */
  const lastEmpty = list.data?.pages.at(-1)?.memories.length === 0;
  useEffect(() => {
    if (
      lastEmpty &&
      hasNextPage &&
      !isFetchingNextPage &&
      !isFetchNextPageError
    )
      void fetchNextPage({ cancelRefetch: false });
  }, [
    lastEmpty,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  ]);
  const stillLooking = hasNextPage && !isFetchNextPageError;
  const readMore = useCallback(
    () => void fetchNextPage({ cancelRefetch: false }),
    [fetchNextPage],
  );
  return (
    // One section, so no title: the page title already names it.
    <PageSection action={action} description={description}>
      {/*
        Shown once there is a memory to search, or something typed. The server searches every
        memory, so a memory not read yet is found.
      */}
      {typed || search || memories.length > 0 ? (
        <SearchInput
          aria-label="Search memories"
          className="mt-2"
          maxLength={MEMORY_SEARCH_MAX}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Search memories"
          value={typed}
        />
      ) : null}
      {list.isPending ? null : list.error && !list.data ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(list.error)}
        </p>
      ) : memories.length ? (
        <MemoryRows
          botName={botName}
          memories={memories}
          sources={sources.data}
        />
      ) : stillLooking ? (
        <p className="mt-4 text-muted-foreground text-sm" role="status">
          {search ? "Searching your memories…" : "Loading your memories…"}
        </p>
      ) : search ? (
        <PageEmpty icon={IconSearch} title="No matches">
          {`No memory matches "${search}". Clear the search to see them all.`}
        </PageEmpty>
      ) : (
        <PageEmpty icon={IconBrain} title="No memories yet">
          Memories will appear here as your Bots learn, or you can add them
          manually.
        </PageEmpty>
      )}
      {/* Straight after the facts, so the two lists read as one card; reading on comes after both. */}
      {after}
      {memories.length > 0 ? (
        <MoreMemories
          error={list.error}
          failed={isFetchNextPageError}
          fetching={isFetchingNextPage}
          more={!!hasNextPage}
          onMore={readMore}
        />
      ) : null}
    </PageSection>
  );
}

/** From this many rows the list draws only the ones near the screen. */
export const DRAW_NEAR_SCREEN_FROM = 100;

/** Rows drawn past each end of the screen, and either side of the row with focus. */
const NEAR_SCREEN_OVERSCAN = 8;

/**
 * The rows. A short list is drawn whole. A long one draws only the rows in and near the screen, in a
 * box as tall as the whole list (TanStack Virtual, each row measured as it draws, since a memory can
 * be a line or a paragraph), inside whatever scrolls the page: the app's page column, or a skin's
 * own. Where nothing scrolls the page, the list is drawn whole.
 */
function MemoryRows({
  memories,
  sources,
  botName,
}: {
  memories: MemoryRecord[];
  sources: MemorySource[] | undefined;
  botName: (id: string | null) => string;
}) {
  const rowsRef = useRef<HTMLDivElement>(null);
  const scroller = useScrollParent(rowsRef);
  const long = memories.length >= DRAW_NEAR_SCREEN_FROM && scroller !== null;
  const row = (memory: MemoryRecord, index: number) => {
    const source = memory.sourceId
      ? sources?.find((entry) => entry.id === memory.sourceId)
      : undefined;
    return (
      <>
        {index > 0 ? <Separator /> : null}
        <MemoryRow
          botName={botName(source?.botId ?? memory.formedByBotId)}
          memory={memory}
          source={source}
        />
      </>
    );
  };
  return (
    <PageRows>
      <div ref={rowsRef}>
        {long ? (
          <NearScreenRows
            memories={memories}
            row={row}
            rows={rowsRef}
            scroller={scroller}
          />
        ) : (
          memories.map((memory, index) => (
            <Fragment key={memory.id}>{row(memory, index)}</Fragment>
          ))
        )}
      </div>
    </PageRows>
  );
}

function NearScreenRows({
  memories,
  row,
  rows,
  scroller,
}: {
  memories: MemoryRecord[];
  row: (memory: MemoryRecord, index: number) => ReactNode;
  rows: RefObject<HTMLDivElement | null>;
  scroller: HTMLElement;
}) {
  // Where the list starts in what scrolls: the title, the description and the search are above it.
  const scrollMargin = useOffsetIn(rows, scroller);
  /*
   * How tall a row was while the list was drawn whole, read before this replaces it: the rows not
   * measured yet are guessed at that, so the rows above the screen come to the height they were and
   * what the person is looking at stays where it was as the list turns into this one.
   */
  const [rowHeight] = useState(() => {
    const drawn = rows.current?.querySelectorAll("[data-slot=item]").length;
    const height = rows.current?.offsetHeight;
    return drawn && height ? height / drawn : 120;
  });
  // The row with focus, and the rows either side, stay drawn wherever the scroll is.
  const { rangeExtractor, focusProps } = useFocusBand(NEAR_SCREEN_OVERSCAN);
  const virtualizer = useVirtualizer({
    count: memories.length,
    getScrollElement: () => scroller,
    /*
     * Where the page is scrolled to now. The list turns into this one as a page lands, with the
     * person part way down it, and the virtualizer starts by scrolling to where it is told it is:
     * left at its default of the top, it threw the person back to the top of the list.
     */
    initialOffset: () => scroller.scrollTop,
    estimateSize: () => rowHeight,
    /*
     * A row's height as drawn, fraction and all. The virtualizer's own measure rounds it to a whole
     * pixel, and a row of text is rarely a whole pixel tall: the rounding added up row by row, and
     * the rows on screen slid as the list turned into this one.
     */
    measureElement: (element) => element.getBoundingClientRect().height,
    overscan: NEAR_SCREEN_OVERSCAN,
    rangeExtractor,
    scrollMargin,
    getItemKey: (index) => memories[index]?.id ?? index,
  });
  return (
    <div
      className="relative w-full"
      data-memory-rows="near-screen"
      {...focusProps}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((item) => {
        const memory = memories[item.index];
        if (!memory) return null;
        return (
          <div
            className="absolute top-0 left-0 w-full"
            data-index={item.index}
            key={item.key}
            ref={virtualizer.measureElement}
            style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
          >
            {row(memory, item.index)}
          </div>
        );
      })}
    </div>
  );
}

/** The nearest element above `ref` that scrolls up and down, or null when nothing does. */
function useScrollParent(
  ref: RefObject<HTMLElement | null>,
): HTMLElement | null {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node = ref.current?.parentElement ?? null;
    while (node) {
      const { overflowY } = getComputedStyle(node);
      if (overflowY === "auto" || overflowY === "scroll") break;
      node = node.parentElement;
    }
    setScroller(node);
  }, [ref]);
  return scroller;
}

/**
 * How far below the top of what `scroller` scrolls `ref` starts, kept as the content above it
 * changes height (Learn more opened, a notice, the window narrowed).
 */
function useOffsetIn(
  ref: RefObject<HTMLElement | null>,
  scroller: HTMLElement,
): number {
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const element = ref.current;
      if (!element) return;
      setOffset(
        Math.round(
          element.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop,
        ),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    const content = scroller.firstElementChild;
    if (content) observer.observe(content);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [ref, scroller]);
  return offset;
}

/**
 * Under the list: the next page, read as the person nears the end (an observer on this, within the
 * page's own scroller), or with the button where there is no observer. What failed and a way to try
 * again when a page couldn't be read; nothing at the end of the list.
 */
function MoreMemories({
  more,
  fetching,
  failed,
  error,
  onMore,
}: {
  more: boolean;
  fetching: boolean;
  failed: boolean;
  error: unknown;
  onMore: () => void;
}) {
  // Always drawn, so the scroller it sits in is known before there is more to read.
  const sentinel = useRef<HTMLDivElement>(null);
  const scroller = useScrollParent(sentinel);
  useEffect(() => {
    const element = sentinel.current;
    if (
      !more ||
      fetching ||
      failed ||
      !element ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onMore();
      },
      // A screen ahead, so the next page is there before the person reaches the end.
      { root: scroller, rootMargin: "800px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [more, fetching, failed, onMore, scroller]);
  return (
    <div
      className={more ? "mt-4 flex flex-col items-start gap-2" : undefined}
      data-memory-more={more ? "" : undefined}
      ref={sentinel}
    >
      {!more ? null : failed ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(error, "Couldn't load more memories. Try again.")}
        </p>
      ) : null}
      {more ? (
        <Button
          disabled={fetching}
          onClick={onMore}
          size="sm"
          variant="outline"
        >
          {fetching ? "Loading…" : failed ? "Try again" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The day a fact was read, in the person's locale: "Nov 13", with the year when it is not this
 * year. Null for a date that doesn't parse, so the line leaves it out.
 */
function dayOf(iso: string, now: Date = new Date()): string | null {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  return formatDate(when, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** "Needs review", as a label: the fact waits on the person, so it is drawn in `warning`. */
function NeedsReview() {
  return (
    <Badge className="ml-1.5" variant="warning">
      Needs review
    </Badge>
  );
}

/**
 * One memory: the fact itself, then where it came from. Whether Bots use it is a switch; editing
 * its words opens a dialog, and confirming or forgetting it are the buttons beneath.
 */
export function MemoryRow({
  memory,
  botName,
  source,
}: {
  memory: MemoryRecord;
  botName: string;
  /** The memory source that read it in, for an imported memory whose source is listed. */
  source?: MemorySource;
}) {
  const [editing, setEditing] = useState(false);
  const drawn = useRedesignDrawn();
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const update = (input: {
    content?: string;
    enabled?: boolean;
    reviewState?: "confirmed";
  }) => save.mutate({ id: memory.id, input });
  // Intelligence keeps only the words of a memory it holds for this person, so it can be edited or
  // forgotten here but not paused or reviewed.
  const heldByIntelligence = memory.formedBy === "intelligence";
  /*
   * Brought over from another assistant. One kept as a Bot's own (a Claude project's, a Grok Bot's)
   * is said to be imported, as every imported memory is, never formed by the Bot: only that Bot uses
   * it, which is what the person needs to know of the Bot.
   */
  const broughtOver = importedFrom(memory) !== null;
  const botsOwn = memory.formedBy === "bot";
  const formedByBot = botsOwn && !broughtOver;
  const status = heldByIntelligence
    ? "Kept in the backend"
    : !memory.enabled
      ? "Turned off"
      : formedByBot
        ? `Formed by ${botName}`
        : botsOwn
          ? `Only ${botName} uses it`
          : memory.reviewState === "unreviewed"
            ? "Imported"
            : "Reviewed";
  // A label of its own, not words at the end of the line: it waits on the person.
  const needsReview =
    !heldByIntelligence &&
    memory.enabled &&
    memory.reviewState === "unreviewed";
  const readDay = memory.observedAt ? dayOf(memory.observedAt) : null;
  const imported = memory.formedBy === "import";
  // The record an imported memory came from. The source it was read in by is said on the line below.
  const sourceName = source?.title ?? memory.sourceApp;
  const provenance =
    imported && sourceName && memory.provenance.startsWith(`${sourceName}: `)
      ? memory.provenance.slice(sourceName.length + 2)
      : memory.provenance;
  /*
   * Brought from another assistant ("Imported from ChatGPT"): the first line already says where it
   * came from, and there is no source to turn off or record to open, so no second line saying it
   * again.
   */
  const saysWhereAlready =
    !source &&
    !memory.sourceLink &&
    !!memory.sourceApp &&
    memory.provenance.includes(memory.sourceApp);
  return (
    <Item data-row="fact" size="sm">
      {/* The new design marks each fact with its note glyph. */}
      {drawn ? (
        <ItemMedia variant="icon">
          <IconStickyNote />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle className="line-clamp-none whitespace-pre-wrap">
          {memory.content}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {/*
           * A Bot's memory says where it read the fact in words: the app, linked to the record,
           * and the day. The server's provenance for it is the raw address and timestamp, so it
           * is not shown.
           */}
          {formedByBot ? (
            <>
              From{" "}
              {memory.sourceLink ? (
                <a href={memory.sourceLink} target="_blank" rel="noreferrer">
                  {memory.sourceApp ?? "the record"}
                </a>
              ) : (
                (memory.sourceApp ?? "a conversation")
              )}
              {readDay ? ` · ${readDay}` : ""}
            </>
          ) : (
            provenance
          )}{" "}
          · {status}
          {needsReview ? <NeedsReview /> : null}
        </ItemDescription>
        {imported && !saysWhereAlready && (
          <ItemDescription className="line-clamp-none">
            {source
              ? `Read in by ${botName} from ${source.title}`
              : `Read in from ${memory.sourceApp ?? "a connector"}`}
            {memory.sourceLink && (
              <>
                {" · "}
                <a href={memory.sourceLink} target="_blank" rel="noreferrer">
                  Open record
                </a>
              </>
            )}
            {source && (
              <>
                {" · "}
                <Link
                  params={{ agentId: source.botId }}
                  to="/bots/$agentId/memory"
                >
                  Turn off or remove this source
                </Link>
              </>
            )}
          </ItemDescription>
        )}
        {/* A set, so it wraps onto its own line rather than crowding the fact. */}
        <ItemFooter>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                save.reset();
                setEditing(true);
              }}
              size="sm"
              variant="outline"
            >
              Edit
            </Button>
            {memory.reviewState === "unreviewed" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => update({ reviewState: "confirmed" })}
              >
                Confirm
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={forget.isPending}
              onClick={() => forget.mutate(memory.id)}
            >
              Forget
            </Button>
          </div>
        </ItemFooter>
        {!editing && (save.error || forget.error) && (
          <p role="alert" className="text-destructive text-sm">
            {failureSaid(save.error ?? forget.error)}
          </p>
        )}
      </ItemContent>
      {heldByIntelligence ? null : (
        <ItemActions>
          {/* Binary and immediate: Bots stop or start using it when switched. */}
          <Switch
            aria-label={`Use this memory: ${clip(memory.content)}`}
            checked={memory.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        </ItemActions>
      )}
      {editing ? (
        <EditMemoryDialog
          memory={memory}
          onClose={() => setEditing(false)}
          onSave={(content) =>
            save.mutate(
              { id: memory.id, input: { content } },
              { onSuccess: () => setEditing(false) },
            )
          }
          error={failureSaid(save.error)}
          saving={save.isPending}
        />
      ) : null}
    </Item>
  );
}

/** A memory's words, cut short enough to name the switch beside them. */
function clip(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The memory's words in a dialog. Saving rewrites them; the server records it as edited. */
function EditMemoryDialog({
  memory,
  saving,
  error,
  onSave,
  onClose,
}: {
  memory: MemoryRecord;
  saving: boolean;
  error: ReactNode;
  onSave: (content: string) => void;
  onClose: () => void;
}) {
  const [content, setContent] = useState(memory.content);
  const id = useId();
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit memory</DialogTitle>
          <DialogDescription>Change what your Bots remember.</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Field>
            <FieldLabel className="sr-only" htmlFor={id}>
              Memory
            </FieldLabel>
            <Textarea
              autoFocus
              id={id}
              maxLength={6000}
              onChange={(event) => setContent(event.target.value)}
              rows={5}
              value={content}
            />
          </Field>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={saving || !content.trim()}
            onClick={() => onSave(content)}
            size="sm"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
