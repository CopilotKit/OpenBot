import {
  type InfiniteData,
  keepPreviousData,
  type UseInfiniteQueryOptions,
  useInfiniteQuery,
} from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { IconCheck, IconSearch } from "@/components/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { isComposing } from "@/lib/composing";
import { failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

/**
 * A searchable list that pages from the server, for picking one of tens of thousands: a Bot or a
 * person on Admin > Audit's filter chips and on What would happen.
 *
 * An organization of tens of thousands of people has a copy of each Bot OpenBot starts with for
 * every one of them, so a menu that listed them all read them all. Here the server is asked for one
 * page at a time, narrowed by what is typed (name, or whose it is), the way the audit tools of the
 * large admin consoles find a user, and the next page loads as the list is scrolled to its end, or
 * with Show more.
 *
 * The WAI-ARIA combobox with a list (aria-autocomplete="list"): focus stays in the box, the arrow
 * keys move through the list, Enter picks the highlighted entry and a press picks any. `extras` are
 * short lists the page already holds (teams, directory groups), narrowed here by the same words.
 */

export type PickerOption = {
  value: string;
  label: string;
  /** A second line: whose a Bot is, or a person's address. */
  detail?: string | undefined;
};

export type PickerGroup = { heading: string; options: PickerOption[] };

/** How long typing rests before the server is asked. */
const DEBOUNCE_MS = 150;

export function PagedPicker<Page, Key extends readonly unknown[]>({
  label,
  placeholder,
  queryFor,
  toOptions,
  selected,
  onChoose,
  pagedHeading,
  extras = [],
  noMatch,
  nothingYet,
  multiple = false,
}: {
  /** Whether several may be chosen, each pressed in turn. */
  multiple?: boolean;
  /** What the list is called to a screen reader: "Bots", "People". */
  label: string;
  placeholder: string;
  /** The server's pages for what was typed (trimmed; empty for everything). */
  queryFor: (
    search: string,
  ) => UseInfiniteQueryOptions<Page, Error, InfiniteData<Page>, Key, string>;
  toOptions: (page: Page) => PickerOption[];
  /** The values chosen now, shown ticked. */
  selected: readonly string[];
  /** Called with the entry pressed and whether it is now chosen. */
  onChoose: (option: PickerOption, chosen: boolean) => void;
  /** A heading over the server's entries, where `extras` follow them. */
  pagedHeading?: string;
  extras?: PickerGroup[];
  /** Said when nothing matches what was typed. */
  noMatch: (typed: string) => string;
  /** Said when there is nothing at all. */
  nothingYet: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState("");
  const search = useDebounced(typed.trim(), DEBOUNCE_MS);
  const pages = useInfiniteQuery({
    ...queryFor(search),
    // What was found stays while the answer to more typing is on its way.
    placeholderData: keepPreviousData,
  });
  const found = pages.data?.pages.flatMap(toOptions) ?? [];
  const words = search.toLowerCase();
  const groups = extras
    .map((group) => ({
      heading: group.heading,
      options: group.options.filter(
        (option) =>
          !words ||
          option.label.toLowerCase().includes(words) ||
          option.detail?.toLowerCase().includes(words),
      ),
    }))
    .filter((group) => group.options.length > 0);
  const every = [...found, ...groups.flatMap((group) => group.options)];
  const [active, setActive] = useState(0);
  // A new answer highlights its first entry.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new search moves the highlight.
  useEffect(() => setActive(0), [search]);
  const current = Math.min(active, every.length - 1);

  // The next page loads as Show more scrolls into view at the end of the list.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  useEffect(() => {
    const button = more.current;
    if (!button || !hasNextPage || typeof IntersectionObserver === "undefined")
      return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          !isFetchingNextPage
        )
          void fetchNextPage();
      },
      { root: list.current },
    );
    watcher.observe(button);
    return () => watcher.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // The highlighted entry is kept in view.
  useEffect(() => {
    list.current
      ?.querySelector(`[data-index="${current}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const choose = (option: PickerOption) =>
    onChoose(option, !selected.includes(option.value));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter and the arrows belong to the input method while it is building a character.
    if (isComposing(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (every.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + every.length) % every.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = every[current];
      if (option) choose(option);
    }
  };

  const row = (option: PickerOption, index: number): ReactNode => {
    const ticked = selected.includes(option.value);
    const highlighted = index === current;
    return (
      // Focus stays in the box (aria-activedescendant), so an entry is never tabbed to; the box's
      // keys choose it, and so does a press.
      // biome-ignore lint/a11y/useKeyWithClickEvents: chosen with the box's keys, which keep focus.
      <div
        aria-selected={ticked}
        className={cn(
          "relative flex min-w-0 cursor-default select-none items-center gap-2 rounded-md py-1 pr-8 pl-1.5 text-sm",
          highlighted && "bg-accent text-accent-foreground",
        )}
        data-highlighted={highlighted || undefined}
        data-index={index}
        data-picker-option={option.value}
        id={optionId(index)}
        key={option.value}
        onClick={() => choose(option)}
        onMouseDown={(event) => event.preventDefault()}
        onMouseMove={() => {
          if (!highlighted) setActive(index);
        }}
        role="option"
        tabIndex={-1}
      >
        <div className="min-w-0 flex-1">
          <p className="truncate">{option.label}</p>
          {option.detail ? (
            <p
              className={cn(
                "truncate text-xs",
                highlighted
                  ? "text-accent-foreground/70"
                  : "text-muted-foreground",
              )}
            >
              {option.detail}
            </p>
          ) : null}
        </div>
        {ticked ? (
          <IconCheck className="pointer-events-none absolute right-2 size-4" />
        ) : null}
      </div>
    );
  };

  const firstLoad = pages.isPending;
  const failed = pages.isError && !pages.data;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <InputGroup className="h-8">
        <InputGroupAddon>
          <IconSearch />
        </InputGroupAddon>
        <InputGroupInput
          aria-activedescendant={
            current >= 0 && every.length > 0 ? optionId(current) : undefined
          }
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded
          aria-label={placeholder}
          autoComplete="off"
          autoFocus
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          role="combobox"
          spellCheck={false}
          value={typed}
        />
      </InputGroup>
      <div
        aria-busy={pages.isFetching || undefined}
        aria-label={label}
        aria-multiselectable={multiple || undefined}
        className="no-scrollbar -mx-1 flex max-h-72 scroll-py-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-1"
        id={listId}
        ref={list}
        role="listbox"
      >
        {pagedHeading && (found.length > 0 || groups.length > 0) ? (
          <p className="px-1.5 pt-1 pb-0.5 text-muted-foreground text-xs">
            {pagedHeading}
          </p>
        ) : null}
        {found.map((option, index) => row(option, index))}
        {failed ? (
          <p className="px-1.5 py-1.5 text-destructive text-sm" role="alert">
            {failureSaid(pages.error)}
          </p>
        ) : firstLoad ? (
          <p className="px-1.5 py-1.5 text-muted-foreground text-sm">
            Loading…
          </p>
        ) : found.length === 0 && groups.length === 0 ? (
          <p className="px-1.5 py-1.5 text-muted-foreground text-sm">
            {search ? noMatch(search) : nothingYet}
          </p>
        ) : null}
        {hasNextPage ? (
          <button
            className="rounded-md px-1.5 py-1 text-left text-muted-foreground text-sm hover:bg-muted"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
            onMouseDown={(event) => event.preventDefault()}
            ref={more}
            type="button"
          >
            {isFetchingNextPage ? "Loading…" : "Show more"}
          </button>
        ) : null}
        {pages.isFetchNextPageError ? (
          <p className="px-1.5 py-1 text-destructive text-sm" role="alert">
            {failureSaid(pages.error)}
          </p>
        ) : null}
        {groups.map((group, groupIndex) => {
          const before =
            found.length +
            groups
              .slice(0, groupIndex)
              .reduce((count, earlier) => count + earlier.options.length, 0);
          return (
            <div className="flex flex-col gap-0.5" key={group.heading}>
              <p className="mt-1 border-border border-t px-1.5 pt-1.5 pb-0.5 text-muted-foreground text-xs">
                {group.heading}
              </p>
              {group.options.map((option, index) =>
                row(option, before + index),
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
