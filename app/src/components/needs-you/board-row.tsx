import {
  Fragment,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconDots } from "@/components/icons";
import { MetaLine } from "@/components/meta-line";
import { PlaceLink } from "@/components/tasks-list/place-link";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { statusFill } from "@/components/ui/status-tint";
import type { EntryPlace } from "@/lib/tasks-list/place";
import { cn } from "@/lib/utils";

/**
 * An action a row can put in its menu when its line has no room: the button drawn on the row, and
 * the same action as an item in the row's "More actions" menu.
 */
export type SecondaryAction = {
  key: string;
  button: ReactNode;
  menuItem: ReactNode;
};

/**
 * One row of the Needs you board, whatever it holds: a question, an action to allow, a task, or
 * something a check-in found. One shape for all of them, so the board reads as one list.
 *
 * An icon in a small square (tinted where a Bot is stopped on the person), the title and one line
 * of detail, a quiet line of where and when, and the row's actions on the right. `more` is what
 * opens under the row; `onSelect` opens something else instead (a question's answer dialog).
 *
 * WHERE THE ROW IS NARROW (a phone, a chat's width, a window with the sidebar beside it) it stacks:
 * the title in full and the status line across the row, and the actions on a line of their own
 * under them. FOUND LIVE at 390px: with the actions kept beside the words, a task waiting on a
 * question had a title of "P.." and its status ran down the row a word to a line. Where the row is
 * wide, the actions sit on the right and the title and detail are cut to a line until it is opened.
 * Whether it is narrow is the row's own width (a container query), not the window's.
 *
 * `secondary` are the actions that matter least (Mark done, Open beside a task's answers). They are
 * buttons on the row while its line has room for them, and move into a "More actions" menu when it
 * does not, measured on the row as drawn.
 *
 * ONLY WHAT GOES SOMEWHERE LOOKS AS IF IT DOES. Given a `place` (lib/tasks-list/place.ts), the words
 * are a link to it. Otherwise they are pressable only when a press shows something: what opens under
 * the row (`more`), what `onSelect` opens, or words cut short at the row's width, measured as drawn.
 * Found in dogfooding (18 Dec 2026): every title took a link's pointer and most went nowhere, since a
 * press only unfolded words that were already whole.
 */
export function BoardRow({
  icon,
  state,
  waiting = false,
  title,
  detail,
  meta = [],
  actions,
  secondary = [],
  more,
  open: openFromParent,
  wholeDetail = false,
  readDetail = false,
  onSelect,
  place = null,
  actionsBeside = false,
  quiet = false,
  actionsOnHover = false,
}: {
  icon: ReactNode;
  /** Where a task's row stands, for finding it: "failed", "stopped", "working". */
  state?: string;
  /** A Bot is stopped on this: the icon's square is tinted. */
  waiting?: boolean;
  title: ReactNode;
  detail?: string | null;
  /** Small pieces of where and when, joined with a dot (MetaLine); a missing one is left out. */
  meta?: ReactNode[];
  /**
   * The row's answers. Given as a function, it is handed the folded secondary actions' menu items
   * (null while they are buttons) to put in a menu of its own, so the row never has two menus.
   */
  actions?: ReactNode | ((folded: ReactNode | null) => ReactNode);
  /** Drawn after `actions`, and folded into a menu when the line has no room for them. */
  secondary?: SecondaryAction[];
  /** Drawn under the row while it is open. */
  more?: ReactNode;
  /** Opened by the parent (an Answer button), as well as by a click on the text. */
  open?: boolean;
  /**
   * The detail is never cut: what an approval would act on is read whole before Allow, however
   * long, and broken anywhere rather than run off the row.
   */
  wholeDetail?: boolean;
  /**
   * The detail is what the person is asked for ("Waiting for your approval: …"), so it is read in
   * full, wrapped at word breaks, at every width. Cut to one line it read "hand this to Pipeline…".
   */
  readDetail?: boolean;
  /** A click on the text does this instead of opening the row in place. */
  onSelect?: () => void;
  /**
   * Where the row's words open (lib/tasks-list/place.ts `entryPlace`): they are a link to it. Not with
   * `onSelect` or `more`, which open in place.
   */
  place?: EntryPlace;
  /**
   * The answers stay on the right of the words at every width, as in the Needs you sheet, where the
   * row is short (no detail) and a line of buttons under each row made the list twice as long.
   */
  actionsBeside?: boolean;
  /**
   * The Needs you sheet's row: no box round the icon, no divider, a regular-weight title on up to two
   * lines and a soft fill on hover, so a long list reads as items, not as one block.
   */
  quiet?: boolean;
  /**
   * The answers show while the pointer or the focus is on the row (and always on a touch screen), so
   * a list of the same "Work on it" and ✕ isn't a column of buttons down its right side.
   */
  actionsOnHover?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const open = opened || openFromParent === true;
  const goes = onSelect || more ? null : place;
  const { words, cut } = useCut(!goes && !onSelect && !more && !open);
  // Pressing it shows something: what opens in place, or the rest of words cut short (and folds back).
  const opens = Boolean(onSelect || more || cut || opened);
  const { content, actionLine, folded } = useFolding(secondary.length > 0);
  // The words, measured where they are drawn whichever way they are pressed (`useCut`).
  const text = (
    <span className="block min-w-0" ref={words}>
      <RowText
        detail={detail}
        open={open || wholeDetail || readDetail}
        quiet={quiet}
        title={title}
        whole={wholeDetail}
      />
    </span>
  );
  const hasActions = Boolean(actions) || secondary.length > 0;
  const menuItems = secondary.map((action) => (
    <Fragment key={action.key}>{action.menuItem}</Fragment>
  ));
  return (
    <div
      className={cn(
        "@container/board-row flex flex-col gap-2",
        quiet
          ? "group/board-row relative rounded-lg px-2.5 py-2 transition-colors focus-within:bg-muted hover:bg-muted"
          : "px-3.5 py-3",
      )}
      data-slot="item"
      data-task-state={state}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span
          className={cn(
            quiet
              ? "mt-px flex size-5 shrink-0 items-center justify-center"
              : [
                  "flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-[13px] [&_svg]:size-4",
                  waiting && ["border-warning/30", statusFill.warning],
                ],
          )}
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1" data-slot="item-content" ref={content}>
          {goes ? (
            <PlaceLink className="block w-full min-w-0 text-left" place={goes}>
              {text}
            </PlaceLink>
          ) : opens ? (
            <button
              aria-expanded={open}
              className="block w-full min-w-0 cursor-pointer text-left"
              onClick={() => (onSelect ? onSelect() : setOpened(!opened))}
              type="button"
            >
              {text}
            </button>
          ) : (
            text
          )}
          {/* Joined by MetaLine, so a wrapped line never starts or ends with a "·". */}
          <MetaLine className="mt-1 text-xs" parts={meta} />
        </div>
        {hasActions ? (
          <div
            className={cn(
              // Narrow: a line of its own, under the words (past the icon). Wide: on the right.
              "flex min-w-0 items-center gap-1.5",
              actionsBeside
                ? "shrink-0"
                : "basis-full pl-10 @[40rem]/board-row:shrink-0 @[40rem]/board-row:basis-auto @[40rem]/board-row:pl-0",
              // Folded and still too long, it wraps: nothing is ever cut off.
              folded ? "flex-wrap" : "flex-nowrap",
              /*
               * Over the end of the row, not beside it, so the title has the row's whole width at rest;
               * on hover they fade in on the row's own fill, which fades out under the words' end.
               */
              actionsOnHover &&
                "absolute inset-y-0 right-0 rounded-r-lg bg-linear-to-r from-transparent via-25% via-muted to-muted pr-2.5 pl-10 opacity-0 transition-opacity focus-within:opacity-100 group-hover/board-row:opacity-100 group-focus-within/board-row:opacity-100 pointer-coarse:static pointer-coarse:bg-none pointer-coarse:p-0 pointer-coarse:opacity-100",
            )}
            data-slot="item-actions"
            ref={actionLine}
          >
            {typeof actions === "function"
              ? actions(folded ? menuItems : null)
              : actions}
            {folded ? (
              typeof actions === "function" ? null : (
                <RowMenu
                  label={
                    typeof title === "string"
                      ? `More actions for ${title}`
                      : "More actions"
                  }
                >
                  {menuItems}
                </RowMenu>
              )
            ) : (
              secondary.map((action) => (
                <Fragment key={action.key}>{action.button}</Fragment>
              ))
            )}
          </div>
        ) : null}
      </div>
      {/* Lined up with the words: past the icon and its gap, which the sheet's quiet row draws smaller. */}
      {open && more ? (
        <div className={quiet ? "pl-8" : "pl-10"}>{more}</div>
      ) : null}
    </div>
  );
}

/**
 * A row's menu is as wide as its longest item, on one line, and never wider than the window has room
 * for. Left at the trigger's width it was 128px, and "Allow for this conversation" broke in two.
 */
export const ROW_MENU_WIDTH = "w-max max-w-(--available-width)";

/** A row's menu, behind a "…" button named for what it holds. */
export function RowMenu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button aria-label={label} size="icon-sm" variant="ghost" />}
      >
        <IconDots />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={ROW_MENU_WIDTH}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Whether a row's secondary actions are folded into its menu: when the row is stacked (its actions on
 * a line of their own under its words) and that line is narrower than the actions drawn whole. The
 * width they need whole is remembered from when they were last drawn, so they come back as soon as
 * the line is wide enough again, and a wide row, its actions on the right, never folds.
 *
 * Measured on the row as the browser lays it out. Where nothing is laid out (no ResizeObserver, or
 * every width zero), nothing folds.
 *
 * Measured again whenever what is on the action line changes, not only when the line or the words
 * change size. FOUND LIVE at 390px: a task's row was drawn first with Stop, Mark done and Open, which
 * fit; its question's Answer and Dismiss arrived a moment later, the line overflowed ("Answer ✕ Stop
 * Mark done Ope…"), and nothing folded, because the line kept its width and height and the words did
 * not move. An approval's row folded only because its reason, arriving with its Allow, made the
 * words taller. So the buttons on the line are watched too: added, removed, relabelled or resized.
 */
function useFolding(enabled: boolean) {
  const content = useRef<HTMLDivElement>(null);
  const actionLine = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(false);
  const foldedNow = useRef(false);
  const wholeWidth = useRef(0);
  useLayoutEffect(() => {
    const words = content.current;
    const line = actionLine.current;
    if (
      !enabled ||
      !words ||
      !line ||
      typeof ResizeObserver === "undefined" ||
      typeof MutationObserver === "undefined"
    )
      return;
    const fold = (next: boolean) => {
      foldedNow.current = next;
      setFolded(next);
    };
    const check = () => {
      const stacked =
        line.getBoundingClientRect().top >=
        words.getBoundingClientRect().bottom - 1;
      if (!stacked) {
        if (foldedNow.current) fold(false);
        return;
      }
      if (!foldedNow.current) {
        if (line.scrollWidth > line.clientWidth + 1) {
          wholeWidth.current = line.scrollWidth;
          fold(true);
        }
      } else if (line.clientWidth >= wholeWidth.current) fold(false);
    };
    const sizes = new ResizeObserver(check);
    // The line, the words, and each button on the line, so a button growing (its font arriving, its
    // label changing) is measured as well as one added.
    const watchSizes = () => {
      sizes.disconnect();
      sizes.observe(line);
      sizes.observe(words);
      for (const button of line.children) sizes.observe(button);
    };
    const buttons = new MutationObserver(() => {
      watchSizes();
      check();
    });
    check();
    watchSizes();
    buttons.observe(line, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      buttons.disconnect();
      sizes.disconnect();
    };
  }, [enabled]);
  return { content, actionLine, folded };
}

/**
 * Whether the row's words are cut short as drawn (a title or a detail clamped to its lines), so a
 * press has the rest to show. Measured on the words as the browser lays them out, again whenever
 * they change size; while `measuring` is off (the row open, or its words a link) the last answer
 * stands. Where nothing is laid out (no ResizeObserver), nothing is cut.
 */
function useCut(measuring: boolean) {
  const words = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const shown = words.current;
    if (!measuring || !shown || typeof ResizeObserver === "undefined") return;
    const check = () =>
      setCut(
        [...shown.children].some(
          (part) =>
            part.scrollHeight > part.clientHeight + 1 ||
            part.scrollWidth > part.clientWidth + 1,
        ),
      );
    const sizes = new ResizeObserver(check);
    sizes.observe(shown);
    for (const part of shown.children) sizes.observe(part);
    check();
    return () => sizes.disconnect();
  }, [measuring]);
  return { words, cut };
}

function RowText({
  title,
  detail,
  open,
  whole,
  quiet = false,
}: {
  title: ReactNode;
  detail?: string | null;
  open: boolean;
  whole: boolean;
  quiet?: boolean;
}) {
  return (
    <>
      <span
        className={cn(
          "block text-sm leading-snug",
          quiet
            ? "line-clamp-2 font-normal"
            : [
                "font-medium",
                // Read in full where the row is narrow; cut to a line beside its actions where it is wide.
                open
                  ? "line-clamp-none"
                  : "line-clamp-none @[40rem]/board-row:line-clamp-1",
              ],
        )}
        data-slot="item-title"
      >
        {title}
      </span>
      {detail ? (
        <span
          className={cn(
            "mt-0.5 block text-[13px] text-muted-foreground",
            whole
              ? "line-clamp-none break-all"
              : open
                ? "line-clamp-none whitespace-pre-wrap"
                : "line-clamp-1",
          )}
        >
          {detail}
        </span>
      ) : null}
    </>
  );
}

/** A tag in a row's meta line: the app it was read with. */
export function MetaTag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border border-border px-1.5 py-px text-[11px]">
      {children}
    </span>
  );
}
