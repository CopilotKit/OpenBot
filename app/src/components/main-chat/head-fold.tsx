import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

/**
 * A CONVERSATION'S HEAD FOLDS, IT NEVER OVERLAPS. What sits in a conversation's head beside its name
 * (the Chief of Staff's lists, Look now, Work, Call, Add people, Files, Canvas, Computer, the Bot's
 * settings) gives way, in a fixed order, to its Chat options or Subthread options ("…") as the head
 * narrows, so nothing is drawn over anything else and the name keeps a readable width.
 *
 * Measured, not guessed: which controls a head carries depends on the conversation, the person's
 * rights and the side panel beside it, so no one width can say when they stop fitting. After each
 * change of size or content every fold is undone, the head is measured as it is drawn, and the least
 * needed control folds, one at a time, until the head fits. This is the priority overflow GitHub's
 * Primer (UnderlineNav: labels go first, then items move one by one into its More menu) and
 * Microsoft's Fluent (Overflow, items with priorities) use, fitted to a head whose name is the one
 * thing that shrinks. The labels the head already hides where it is narrow (Look now, Work, Call:
 * conversation-head.css, planning.css) go first, by their own container rules.
 */

/**
 * The order things fold in, the first to go first: what the design's head gives up first on a phone
 * (Files, Canvas, Computer, Add people, the Bot's settings), then Work, then Call last (its 439px and
 * 379px); the Chief of Staff's lists go before all of them, as they always have, and its Look now,
 * that conversation's own action, just before Call. A conversation's Keep private or Share again
 * (Bot Admin, for whoever started it) goes next after the lists, before Files: a change made once,
 * not a control used while talking. With it the marker of who it reaches ("Private", "Shared with
 * people who use …") gives up its words and stays as its icon.
 */
export const HEAD_FOLD_ORDER = [
  "lists",
  "privacy",
  "files",
  "canvas",
  "computer",
  "people",
  "settings",
  "task",
  "work",
  "look",
  "call",
] as const;

export type HeadFoldKey = (typeof HEAD_FOLD_ORDER)[number];

/** The least room a conversation's name keeps before the head folds another control. */
export const HEAD_TITLE_ROOM_PX = 128;

const FOLDS = "[data-head-fold]";
const TITLE = "[data-head-title]";
/** The name's group, the one part of the head that shrinks. */
const START = "[data-head-start]";

/**
 * The room the name has on one line, and the width it needs there. Measured on one line even where
 * a phone lets the name take two: a name that wraps has no overflow, so measured as drawn it always
 * seemed to fit, and the head kept its controls while the name broke over two lines beside them.
 * Set and put back in one go, before anything paints; a style is no attribute the head watches.
 */
function titleOnOneLine(title: HTMLElement): { room: number; need: number } {
  const wrap = title.style.whiteSpace;
  const clamp = title.style.display;
  title.style.whiteSpace = "nowrap";
  title.style.display = "block";
  const room = title.clientWidth;
  const need = title.scrollWidth;
  title.style.whiteSpace = wrap;
  title.style.display = clamp;
  return { room, need };
}

/** What fits: nothing drawn past the head or past the name's group, and the name readable. */
function fits(head: HTMLElement): boolean {
  if (head.scrollWidth > head.clientWidth + 1) return false;
  const start = head.querySelector<HTMLElement>(START);
  if (start && start.scrollWidth > start.clientWidth + 1) return false;
  const title = head.querySelector<HTMLElement>(TITLE);
  if (!title) return true;
  const { room, need } = titleOnOneLine(title);
  return room + 1 >= Math.min(need, HEAD_TITLE_ROOM_PX);
}

/** Unfolds the head, then folds in order until it fits: the keys folded, in that order. */
export function settleHead(head: HTMLElement, on: boolean): HeadFoldKey[] {
  const items = [...head.querySelectorAll<HTMLElement>(FOLDS)];
  for (const item of items) item.removeAttribute("data-folded");
  const folded: HeadFoldKey[] = [];
  if (!on) return folded;
  for (const key of HEAD_FOLD_ORDER) {
    if (fits(head)) break;
    const group = items.filter((item) => item.dataset.headFold === key);
    // Only what the head draws folds: a control it doesn't show now is no row in the menu.
    if (!group.some((item) => item.offsetWidth > 0)) continue;
    for (const item of group) item.setAttribute("data-folded", "");
    folded.push(key);
  }
  return folded;
}

const same = (a: readonly HeadFoldKey[], b: readonly HeadFoldKey[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * The head's folds. `ref` goes on the head, `data-head-start` on its name's group and
 * `data-head-title` on the name itself; `on` only where the
 * head ends in its options, the menu that carries what folds. `folded` is what the menu adds rows for.
 */
export function useHeadFold(on: boolean) {
  const [head, setHead] = useState<HTMLElement | null>(null);
  const [folded, setFolded] = useState<readonly HeadFoldKey[]>([]);
  const measure = useCallback(() => {
    if (!head) return;
    const next = settleHead(head, on);
    setFolded((previous) => (same(previous, next) ? previous : next));
  }, [head, on]);
  useLayoutEffect(() => {
    measure();
    if (!head) return;
    /*
     * Before the head is painted: a new width (the side panel, the window), and anything drawn into
     * it or taken out (a control, a label, a name). Only the head's own size is watched, so folding
     * never reports a size back into the same frame; its folds are attributes, which this ignores.
     */
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    resized?.observe(head);
    const changed = new MutationObserver(measure);
    changed.observe(head, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "hidden", "disabled"],
    });
    // The app's font arriving changes every width without a change of size or content.
    void document.fonts?.ready?.then(measure);
    return () => {
      resized?.disconnect();
      changed.disconnect();
    };
  }, [head, measure]);
  const set = useMemo<ReadonlySet<HeadFoldKey>>(
    () => new Set(folded),
    [folded],
  );
  return { ref: setHead, folded: set };
}

/**
 * One control of the head that may fold, by its key. Drawn as nothing when its control draws nothing,
 * and gone while folded (its row is in the options). Where the head has no options, nothing folds.
 */
export function HeadFold({
  name,
  children,
}: {
  name: HeadFoldKey;
  children: ReactNode;
}) {
  return (
    <div
      className="flex shrink-0 items-center gap-1.5 empty:hidden data-folded:hidden"
      data-head-fold={name}
    >
      {children}
    </div>
  );
}
