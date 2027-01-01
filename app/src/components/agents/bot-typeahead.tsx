import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconCornerDownLeft, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import { type AgentProfile, botPagesQueryOptions } from "@/lib/agents/queries";
import { BOT_SEARCH_MAX, useBotSearch } from "@/lib/agents/search";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { failureSaid } from "@/lib/load-failure";
import { completionOf, matchIn } from "@/lib/teams/people-search";
import { cn } from "@/lib/utils";

/** How many Bots a picker shows at a time, before Show more. */
export const BOT_PICKS_PAGE = 20;

/** How long an answer may take before the box says it is still searching. */
const SLOW_MS = 300;

/**
 * What a Bot picker lists: the server's search of every Bot the person can reach once something is
 * typed, a page at a time, by name. With nothing typed, either nothing (`untyped: "nothing"`), or the
 * person's pinned Bots, and when they have pinned none, the first page of their Bots by name. Never
 * the whole list: a page is read when it is asked for.
 *
 * While more of the same typing is on its way, the last answer stays, narrowed here to what is now
 * typed, so the list follows the keyboard and never empties between keystrokes.
 */
export function useBotPicks({
  query,
  shownFor,
  untyped,
  limit = BOT_PICKS_PAGE,
  untypedLimit = limit,
  enabled = true,
}: {
  /** What to search for, typing rested (`useBotSearch().query`). */
  query: string;
  /** False reads nothing, for a picker that isn't on screen yet. */
  enabled?: boolean;
  /** What is in the box right now, which an older answer is narrowed to until the new one comes. */
  shownFor?: string;
  untyped: "nothing" | "pinned-or-first";
  /** How many Bots a page of the search holds. */
  limit?: number;
  /** How many a page holds with nothing typed. */
  untypedLimit?: number;
}) {
  const typed = enabled && query !== "";
  const listsUntyped = enabled && !typed && untyped === "pinned-or-first";
  const search = useInfiniteQuery({
    ...botPagesQueryOptions({ search: query, orderBy: "name", limit }),
    enabled: typed,
    placeholderData: (previous, previousQuery) => {
      const was = (previousQuery?.queryKey[3] as { search?: string })?.search;
      return was && (query.startsWith(was) || was.startsWith(query))
        ? previous
        : undefined;
    },
  });
  const pinned = useInfiniteQuery({
    ...botPagesQueryOptions({
      group: "pinned",
      orderBy: "name",
      limit: untypedLimit,
    }),
    enabled: listsUntyped,
  });
  const nonePinned =
    pinned.data !== undefined && (pinned.data.pages[0]?.bots.length ?? 0) === 0;
  const first = useInfiniteQuery({
    ...botPagesQueryOptions({ orderBy: "name", limit: untypedLimit }),
    enabled: listsUntyped && nonePinned,
  });

  const source = typed ? search : nonePinned ? first : pinned;
  const active = typed || listsUntyped;
  // Every picker reads this: the one rule of which Bots a list shows, never the coordinator's in
  // the new design (lib/chief-of-staff/coordinator.ts). Nothing is offered until that is known.
  const listed = useListedBot();
  const bots =
    active && listed.ready
      ? source.data?.pages.flatMap((page) =>
          page.bots.filter((bot) => listed.shows(bot.id)),
        )
      : undefined;
  const words = (shownFor ?? query).trim();
  // An answer for other words than the box holds: typing that hasn't rested, or an older search.
  const stale = (typed && search.isPlaceholderData) || words !== query;
  const narrowed =
    bots && stale ? bots.filter((bot) => named(bot, words)) : bots;
  return {
    /** The Bots to list, or undefined while the first answer is on its way. */
    bots: narrowed,
    /** What the list is: a search, the pinned Bots, or the first Bots by name. */
    showing: typed
      ? ("search" as const)
      : nonePinned
        ? ("first" as const)
        : ("pinned" as const),
    /** An older answer standing in while the new one comes. */
    stale,
    fetching: active && (source.isFetching || (!typed && pinned.isFetching)),
    error: active ? (source.error ?? (typed ? null : pinned.error)) : null,
    hasMore: active && !source.isPlaceholderData && source.hasNextPage,
    loadingMore: source.isFetchingNextPage,
    loadMore: () => void source.fetchNextPage(),
    retry: () => void source.refetch(),
  };
}

/** Whether a Bot's name or subtitle has the words in it, as the server matches a search. */
function named(bot: AgentProfile, words: string) {
  const wanted = words.trim().toLowerCase();
  return (
    bot.name.toLowerCase().includes(wanted) ||
    (bot.title ?? "").toLowerCase().includes(wanted)
  );
}

/** One choice listed before the Bots while nothing is typed, such as "The Bot that made it". */
export type ExtraChoice = {
  key: string;
  /** The Bot it sends to, when it is one: it is then not listed again below it. */
  botId?: string;
  label: string;
  media: ReactNode;
  onChoose: () => void;
};

/**
 * The box for picking a Bot by typing: which Bots another may ask, where a comment goes. The
 * WAI-ARIA editable combobox with a list and inline completion, drawn and keyed as the box for
 * adding people to a team (PeopleTypeahead): the server searches every Bot the person can reach by
 * name or subtitle, a page at a time, and the best Bot who can be chosen is highlighted, the rest of
 * its name completed after the caret. Tab takes the completion, Enter chooses, arrows move, Escape
 * closes the list and then empties the box. Focus stays in the box, so several are chosen in a row.
 *
 * `variant="dropdown"` opens the list under the box once something is typed, over the page.
 * `variant="inline"` keeps the list open under the box, for a popover that is only this picker: with
 * nothing typed it lists the pinned Bots, or the first ones by name.
 */
export function BotTypeahead({
  label,
  name,
  placeholder = "Search Bots",
  unavailable,
  onChoose,
  announcement,
  autoFocus = false,
  variant = "dropdown",
  extra = [],
  chooseWord = "Choose",
  avatar = (bot) => (
    <AbstractAvatar
      finish={bot.finish}
      name={bot.name}
      seed={bot.avatarSeed}
      size={24}
    />
  ),
}: {
  /** What the list of Bots found is called to a screen reader: "Bots this Bot can ask". */
  label: string;
  /** The box's name, for a screen reader. */
  name: string;
  placeholder?: string;
  /** Why a Bot found can't be chosen, in a few words ("Already on"), or null when it can. */
  unavailable: (bot: AgentProfile) => string | null;
  onChoose: (bot: AgentProfile) => void;
  /** Said to a screen reader once the box is empty again: what was just chosen. */
  announcement?: string | undefined;
  autoFocus?: boolean;
  variant?: "dropdown" | "inline";
  /** Choices listed first while nothing is typed (inline only). */
  extra?: readonly ExtraChoice[];
  /** The word beside the highlighted Bot, for what Enter does: "Add", "Send". */
  chooseWord?: string;
  avatar?: (bot: AgentProfile) => ReactNode;
}) {
  const id = useId();
  const listId = `${id}-bots`;
  const optionId = (index: number) => `${id}-bot-${index}`;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const inline = variant === "inline";

  const { typed, setTyped, query } = useBotSearch();
  // Whether the last edit added text: a completion follows typing, never a deletion.
  const [completing, setCompleting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);

  const picks = useBotPicks({
    // An emptied box lists what an empty box lists at once, without waiting for typing to rest.
    query: typed.trim() === "" ? "" : query,
    shownFor: typed,
    untyped: inline ? "pinned-or-first" : "nothing",
  });
  // Typing hasn't rested yet: the answer on screen is for other words.
  const settling = typed.trim() !== "" && typed.trim() !== query;
  const slow = useAfter(picks.fetching || (settling && !picks.bots), SLOW_MS);

  const hasTyped = typed.trim() !== "";
  const open = inline || (hasTyped && !dismissed);
  const extras = inline && !hasTyped ? extra : [];
  const listedFirst = new Set(extras.flatMap((one) => one.botId ?? []));
  const bots = open
    ? (picks.bots ?? []).filter((one) => !listedFirst.has(one.id))
    : [];
  type Row =
    | { kind: "extra"; choice: ExtraChoice }
    | { kind: "bot"; bot: AgentProfile };
  const rows: Row[] = [
    ...extras.map((choice) => ({ kind: "extra" as const, choice })),
    ...bots.map((bot) => ({ kind: "bot" as const, bot })),
  ];
  const whyNot = (row: Row) =>
    row.kind === "extra" ? null : unavailable(row.bot);
  const choosable = rows.flatMap((row, index) =>
    whyNot(row) !== null ? [] : [index],
  );

  // A fresh answer, or different words, put the highlight back on the best Bot that can be chosen.
  const answer = `${hasTyped}:${(picks.bots ?? []).map((one) => one.id).join(",")}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new answer moves the highlight; a Bot that can no longer be chosen is skipped by `current` below.
  useEffect(() => {
    setActive(-1);
  }, [answer]);

  // The highlighted row: the one the arrows or the pointer chose, else the best one. With nothing
  // typed in the inline list, nothing is highlighted until the arrows move, so Enter does nothing.
  const current =
    active >= 0 && choosable.includes(active)
      ? active
      : hasTyped
        ? (choosable[0] ?? -1)
        : -1;
  const row = current >= 0 ? rows[current] : undefined;
  const bot = row?.kind === "bot" ? row.bot : undefined;
  // The Bot's whole name when it starts with what was typed, written as its own.
  const completion =
    open && completing && bot && !picks.stale
      ? completionOf({ name: bot.name, email: "" }, typed)
      : "";
  const shown = completion || typed;
  const caretToEnd = useRef(false);

  useLayoutEffect(() => {
    const box = input.current;
    if (!box || document.activeElement !== box) return;
    if (caretToEnd.current) {
      caretToEnd.current = false;
      box.setSelectionRange(shown.length, shown.length);
    } else if (completion) box.setSelectionRange(typed.length, shown.length);
  }, [completion, typed.length, shown.length]);

  useEffect(() => {
    if (current < 0) return;
    list.current
      ?.querySelector(`[data-index="${current}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const choose = (chosen: Row) => {
    if (whyNot(chosen) !== null) return;
    if (chosen.kind === "extra") chosen.choice.onChoose();
    else onChoose(chosen.bot);
    setTyped("");
    setCompleting(false);
    setActive(-1);
    input.current?.focus();
  };

  const accept = () => {
    caretToEnd.current = true;
    setTyped(shown);
    setCompleting(false);
    input.current?.setSelectionRange(shown.length, shown.length);
  };

  const move = (step: 1 | -1) => {
    if (choosable.length === 0) return;
    const at = choosable.indexOf(current);
    const next =
      at < 0
        ? step === 1
          ? 0
          : choosable.length - 1
        : (at + step + choosable.length) % choosable.length;
    setActive(choosable[next] ?? -1);
    setCompleting(hasTyped);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An input method's Enter picks a character; it isn't this box's.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        if (!open) {
          if (hasTyped) setDismissed(false);
          return;
        }
        move(event.key === "ArrowDown" ? 1 : -1);
        return;
      case "Enter":
        if (!row) return;
        event.preventDefault();
        if (open) choose(row);
        return;
      case "Tab":
        if (!completion || event.shiftKey) return;
        event.preventDefault();
        accept();
        return;
      case "ArrowRight":
      case "End":
        if (completion) accept();
        return;
      case "Escape":
        // The list closes first, then the box empties; only an empty box lets a popover close.
        if (open && !inline) {
          event.preventDefault();
          event.stopPropagation();
          setDismissed(true);
        } else if (typed !== "") {
          event.preventDefault();
          event.stopPropagation();
          setTyped("");
          setCompleting(false);
        }
        return;
    }
  };

  const failed = picks.error && !picks.bots;
  const none =
    picks.bots !== undefined &&
    !picks.stale &&
    !settling &&
    bots.length === 0 &&
    extras.length === 0;
  const status = !open
    ? (announcement ?? "")
    : failed
      ? ""
      : slow
        ? "Searching…"
        : picks.bots && !picks.stale && !settling
          ? hasTyped
            ? bots.length === 0
              ? "No matches"
              : `${bots.length}${picks.hasMore ? "+" : ""} ${bots.length === 1 ? "Bot" : "Bots"} found`
            : (announcement ?? "")
          : "";

  const results = (
    <>
      {failed ? (
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(picks.error)}
          </p>
          <Button
            onClick={picks.retry}
            onMouseDown={(event) => event.preventDefault()}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : !picks.bots && extras.length === 0 ? (
        slow ? (
          <p className="px-3 py-2.5 text-muted-foreground text-sm">
            Searching…
          </p>
        ) : null
      ) : none ? (
        <div className="flex items-start gap-3 px-3 py-2.5">
          <IconSearch className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="font-medium text-sm">
              {hasTyped ? "No matches" : "No Bots yet"}
            </p>
            <p className="break-words text-muted-foreground text-sm">
              {hasTyped
                ? `No Bots match “${typed.trim()}”. Try other words.`
                : "When you make a Bot or one is shared with you, it appears here."}
            </p>
          </div>
        </div>
      ) : (
        <div
          aria-label={label}
          className={cn(
            "no-scrollbar flex scroll-py-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1",
            inline ? "max-h-72" : "max-h-80",
          )}
          id={listId}
          ref={list}
          role="listbox"
        >
          {rows.map((one, index) => {
            const why = whyNot(one);
            const blocked = why !== null;
            const highlighted = index === current;
            const title =
              one.kind === "extra" ? one.choice.label : one.bot.name;
            const subtitle = one.kind === "bot" ? one.bot.title : "";
            return (
              // The box keeps focus (aria-activedescendant), so an option is never tabbed to.
              // biome-ignore lint/a11y/useKeyWithClickEvents: chosen with the box's keys, which keep focus.
              <div
                aria-disabled={blocked || undefined}
                aria-label={[
                  title,
                  subtitle || null,
                  why?.toLowerCase() ?? null,
                ]
                  .filter(Boolean)
                  .join(", ")}
                aria-selected={highlighted}
                className={cn(
                  "flex min-w-0 cursor-default select-none items-center gap-3 rounded-md px-2 py-1.5 text-sm",
                  highlighted && "bg-accent text-accent-foreground",
                  blocked && "opacity-60",
                )}
                data-highlighted={highlighted || undefined}
                data-index={index}
                id={optionId(index)}
                key={
                  one.kind === "extra" ? `extra-${one.choice.key}` : one.bot.id
                }
                onClick={() => choose(one)}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => {
                  if (!blocked && index !== current) setActive(index);
                }}
                role="option"
                tabIndex={-1}
              >
                <span className="flex size-6 shrink-0 items-center justify-center">
                  {one.kind === "extra" ? one.choice.media : avatar(one.bot)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    <Matched text={title} typed={typed} />
                  </p>
                  {subtitle ? (
                    <p
                      className={cn(
                        "truncate text-xs",
                        highlighted
                          ? "text-accent-foreground/70"
                          : "text-muted-foreground",
                      )}
                    >
                      <Matched text={subtitle} typed={typed} />
                    </p>
                  ) : null}
                </div>
                {blocked ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {why}
                  </span>
                ) : highlighted ? (
                  <span
                    aria-hidden
                    className="flex shrink-0 items-center gap-1 text-accent-foreground/70 text-xs"
                  >
                    <IconCornerDownLeft className="size-3.5" />
                    <span className="max-sm:hidden">{chooseWord}</span>
                  </span>
                ) : null}
              </div>
            );
          })}
          {/* The next page, read only when asked for. A button, so outside the options' keys. */}
          {picks.hasMore ? (
            <div className="px-1 pt-0.5" role="presentation">
              <Button
                className="w-full justify-start text-muted-foreground"
                disabled={picks.loadingMore}
                onClick={picks.loadMore}
                onMouseDown={(event) => event.preventDefault()}
                size="sm"
                type="button"
                variant="ghost"
              >
                {picks.loadingMore ? "Loading…" : "Show more"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </>
  );

  return (
    <div
      className={cn("flex min-w-0 flex-col gap-1.5", inline ? null : "pb-1.5")}
    >
      <SearchInput
        aria-activedescendant={
          open && current >= 0 ? optionId(current) : undefined
        }
        aria-autocomplete="both"
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-label={name}
        autoComplete="off"
        autoFocus={autoFocus}
        maxLength={BOT_SEARCH_MAX}
        onChange={(event) => {
          const next = event.target.value;
          const kind = (event.nativeEvent as Partial<InputEvent>).inputType;
          const deleting = kind
            ? kind.startsWith("delete")
            : next.length <= typed.length;
          setTyped(next);
          setCompleting(!deleting);
          setDismissed(false);
        }}
        onKeyDown={onKeyDown}
        // The list closes before the box empties, as the WAI-ARIA combobox has it: marked here,
        // ahead of the search box's own Escape, so this box's `onKeyDown` takes that press.
        onKeyDownCapture={(event) => {
          if (
            event.key === "Escape" &&
            open &&
            !inline &&
            !event.nativeEvent.isComposing
          )
            event.preventDefault();
        }}
        placeholder={placeholder}
        ref={input}
        role="combobox"
        spellCheck={false}
        value={shown}
      >
        <InputGroupAddon>
          <IconSearch />
        </InputGroupAddon>
      </SearchInput>
      <p aria-live="polite" className="sr-only" role="status">
        {status}
      </p>
      {open ? (
        inline ? (
          <div aria-busy={picks.fetching || undefined} className="-mx-1">
            {results}
          </div>
        ) : (
          <div
            aria-busy={picks.fetching || undefined}
            className="overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
            data-slot="bot-typeahead-results"
          >
            {results}
          </div>
        )
      ) : null}
    </div>
  );
}

/** A name or subtitle with the part that matches what was typed in bold. */
function Matched({ text, typed }: { text: string; typed: string }): ReactNode {
  const range = matchIn(text, typed);
  if (!range) return text;
  const [start, end] = range;
  return (
    <>
      {text.slice(0, start)}
      <mark className="bg-transparent font-semibold text-current">
        {text.slice(start, end)}
      </mark>
      {text.slice(end)}
    </>
  );
}

/** Whether `on` has been true for `ms` without a break. */
function useAfter(on: boolean, ms: number): boolean {
  const [after, setAfter] = useState(false);
  useEffect(() => {
    if (!on) {
      setAfter(false);
      return;
    }
    const timer = setTimeout(() => setAfter(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return after;
}
