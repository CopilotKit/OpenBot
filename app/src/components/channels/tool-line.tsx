import {
  createContext,
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useState,
} from "react";
import {
  cutOffPhrase,
  useCutOffWord,
} from "@/components/channels/cut-off-word";
import { IconChevronRight } from "@/components/icons";
import { useToolPlace } from "@/lib/copilot/tool-place";
import { keptByThePage } from "@/lib/page-memory";

/**
 * Inside a fold that draws what it holds once it is opened (`drawnWhenOpened`): the rows drawn there
 * are history, drawn at rest, as they were when every fold drew its rows with the conversation. A
 * row mounted after the conversation opened otherwise takes itself for one arriving live, and faded
 * and slid in each time a "Worked for" line was opened (`useArrivedLive` in chat-transcript.tsx).
 */
export const DrawnWhenOpened = createContext(false);

/**
 * The lines a person opened, by the tool call (or the group of calls) each one draws.
 *
 * KEPT OUTSIDE THE LINE, so a line the person opened stays open while they read it. The SDK draws a
 * tool call through a renderer it may replace, and the transcript can draw a row again, either of
 * which builds the `<details>` anew; held in the element alone, its open state went with it and the
 * output the person was reading folded shut under them. Kept for this page only: a reload, or a
 * conversation opened again later, starts with every line folded, as a reply is first drawn.
 */
const opened = new Set<string>();

/** Forget every line opened on this page, as a reload does. For tests. */
export function forgetOpenedLines(): void {
  opened.clear();
}
keptByThePage(forgetOpenedLines);

/**
 * Whether a fold's contents are drawn: not until it is first opened, and from then on while it is on
 * screen, so closing it again keeps what the person had open inside it ("Show all", a step they had
 * opened). `onToggle` goes on the `<details>`, `onSummaryClick` on its `<summary>`.
 *
 * DRAWN ON THE CLICK, NOT ONLY ON THE TOGGLE. The browser opens a `<details>` and tells it so a task
 * later, so drawn on `toggle` alone a fold opened empty for a frame before what it holds appeared. A
 * click (a press, or Enter or Space on the summary) is React's to render before the browser paints,
 * so the fold opens with its contents in it. A fold opened by code is drawn on its toggle.
 *
 * A FOLDED STEP DRAWS NOTHING BENEATH IT. Seen in the nightly soak, on a conversation with one long
 * turn (thirty meetings of a megabyte, read in 1,650 parts, then thirty DMs): every step's result
 * was drawn inside its folded line, Markdown and all, every step's line inside its folded group, and
 * every group inside the turn's folded "Worked for" line, though nobody could see any of it until
 * they opened them. The tab held 30 MB of text in 33,000 elements, and anything that read the
 * page's text then (the soak's own check for the answer) took Chromium's renderer to 4.7 GB and the
 * tab was killed. A closed `<details>` shows none of what it holds, lays none of it out and gives
 * none of it to a screen reader, so drawing it only once opened changes nothing anyone sees.
 *
 * Used where a fold holds only what is read when it is opened: a step's result (`StepFold`), a
 * group's list of steps and a finished turn's "Worked for" rows (`ToolLine`'s `drawnWhenOpened`).
 * A fold holding a card the page needs while folded (a terminal) still draws it.
 */
export function useDrawnOnceOpened(initiallyOpen: boolean): {
  drawn: boolean;
  onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
  onSummaryClick: () => void;
} {
  const [drawn, setDrawn] = useState(initiallyOpen);
  return {
    drawn,
    onToggle: (event) => {
      if (event.currentTarget.open) setDrawn(true);
    },
    // Opening or closing: either way it has been, or is about to be, opened.
    onSummaryClick: () => setDrawn(true),
  };
}

/**
 * One line for one thing a Bot did.
 *
 * Every tool call in the transcript draws through this, so a browser action, an MCP call and a
 * refusal read as the same kind of event. Detail stays behind a disclosure so the transcript keeps a
 * single-line action rhythm.
 *
 * While it is still running the text shimmers, which is the only signal that the Bot is working on
 * something with nothing to show yet.
 */
/** A label this short stays on one line: "Asked you", "Searched the web", "Fetch". */
const SHORT_LABEL = 32;

export function ToolLine({
  icon,
  label,
  attempted,
  detail,
  lead,
  running,
  refused,
  failed,
  failedLabel,
  notYet,
  interrupted,
  cutOff,
  byYou,
  bare,
  detailOnOneLine,
  openKey,
  live,
  drawnWhenOpened,
  announce,
  wraps,
  children,
}: {
  /**
   * The label is the Bot's words, not a few of the line's own: it wraps, up to three lines, and the
   * icon stands at its first line.
   */
  wraps?: boolean;
  /**
   * The label is said to a screen reader as it changes (`role="status"`): a line that says
   * "Thinking" while the Bot works out its next move, as the "Thinking" line it stands in for did.
   */
  announce?: boolean;
  /**
   * What it opens to is drawn only once it is opened (`useDrawnOnceOpened`), for a line holding
   * nothing that must be on the page while folded: a group's list of steps, which can run to
   * thousands. Lines holding a card the page reads (an approval, a terminal) leave it unset.
   */
  drawnWhenOpened?: boolean;
  /**
   * What is under way right now, shown beneath the line while it is folded and hidden once it is
   * opened, where the full list says the same and more. Only for a line that opens.
   */
  live?: ReactNode;
  /** Drawn before the label, small and muted. A group of steps puts its kinds here. */
  icon?: ReactNode;
  /** What was done, in a couple of words: "Searched Slack", "Filled in", "Read the page". */
  label: string;
  /**
   * What was tried, for a step that was refused: "Save file", not "Saved file". A refused step did
   * not happen, so its line says what was attempted. Without it the label is used.
   */
  attempted?: string;
  /**
   * What it was done to. Muted, and truncated rather than wrapped, except on a refused or failed
   * step, where it is the reason and wraps in full.
   */
  detail?: string;
  /** What the line is about, said before what was done ("Google Calendar  Worked through 2 steps"). */
  lead?: string;
  running?: boolean;
  /** A policy or a boundary said no. Final: nothing the Bot does differently will help. */
  refused?: boolean;
  /** It was permitted and did not work. A different request might. */
  failed?: boolean;
  /**
   * What a failed step says in place of "<label>, didn't work", where the label would claim the step
   * happened: a file that was not saved reads "Didn't save a file", not "Saved a file, didn't work".
   */
  failedLabel?: string;
  /**
   * Nothing was done yet, for an ordinary reason: a computer still starting turned the call away
   * before it reached anything. Muted like a success, because nothing went wrong, and labelled so it
   * does not read as one.
   */
  notYet?: boolean;
  /**
   * The step was under way when its run was cut off, so nobody knows how it ended. Muted, because
   * nothing is known to have gone wrong, and labelled with what was tried so it reads neither as
   * done nor as still happening. Cut off by the person's own Stop, it says "stopped", the job's
   * word (`useCutOffWord`).
   */
  interrupted?: boolean;
  /**
   * A group's line whose own words already say a step of it was cut off ("Ran a command, stopped"):
   * it carries the same word for what reads the line, as `interrupted` does, words unchanged.
   */
  cutOff?: boolean;
  /**
   * The step was handed to the person and they did it themselves. Muted like a success, because it
   * was done, and labelled so it does not read as the Bot having done it.
   */
  byYou?: boolean;
  /** Shown when the line is expanded. Without it the line is not expandable. */
  children?: ReactNode;
  /**
   * The expanded part grows with what it holds instead of scrolling, for children that bound
   * themselves: a group's list of steps, each of which folds its own result. One scrolling box
   * inside another left two scrollbars side by side.
   */
  bare?: boolean;
  /**
   * The detail names what the step acted on (a command, a file), not why it failed, so it stays on
   * one line, truncated, even on a failed step. The reason is in what the line opens to.
   */
  detailOnOneLine?: boolean;
  /**
   * What this line is remembered by while the page is open, so it stays open when it is drawn again.
   * Inside a tool call the transcript draws, the call's own id, unless one is given.
   */
  openKey?: string;
}) {
  const place = useToolPlace();
  const key = openKey ?? place?.toolCallId;
  // Whether the line is folded, for what it shows beneath itself only then (`live`).
  const [folded, setFolded] = useState(
    () => !(key !== undefined && opened.has(key)),
  );
  const contents = useDrawnOnceOpened(!folded);
  // Inside a fold that draws once opened, whatever this line holds is at rest too.
  const atRestAbove = useContext(DrawnWhenOpened);
  // A cut-off step says what happened to it: "stopped" by the person's Stop, else "interrupted".
  const cutOffWord = useCutOffWord();
  const tone = refused
    ? "text-destructive"
    : failed
      ? "text-warning"
      : "text-muted-foreground";

  /*
   * A REFUSED OR FAILED STEP'S DETAIL IS THE REASON, AND A REASON CUT OFF SAYS NOTHING. Truncated,
   * "budget.xlsx can't be sent. Bots c..." left a person on a phone not knowing why, nor what would
   * work. So on those rows the detail wraps in full, and the row wraps too, putting it under the
   * label when it does not fit beside it. Every other row keeps one line, its detail truncated.
   */
  const saysWhy =
    (refused === true || failed === true) &&
    Boolean(detail) &&
    detailOnOneLine !== true;

  const text = (
    <span
      // How a step that never finished ended, for what reads the line: "stopped" or "interrupted".
      data-cut-off={interrupted || cutOff ? cutOffWord : undefined}
      // Still under way, for what reads the line: the shimmer's "In progress".
      data-running={running ? "" : undefined}
      className={`inline-flex min-w-0 max-w-full items-baseline gap-1.5 text-sm ${tone} ${
        running ? "tool-line-running tabular-nums" : ""
      } ${saysWhy ? "flex-wrap" : ""}`}
    >
      {icon ? (
        <span
          className={
            wraps
              ? "flex h-6 shrink-0 items-center self-start"
              : "shrink-0 self-center"
          }
        >
          {icon}
        </span>
      ) : null}
      {lead ? <span className="shrink-0 whitespace-nowrap">{lead}</span> : null}
      {/*
       * Free to shrink, so a long label (a folded run's "Read 1 file, searched for 2 patterns and
       * listed 1 directory") wraps in a phone-width column instead of running past it. The detail
       * shrinks a hundred times faster, but even a hundred times faster still took a few pixels from
       * the label, enough to break "Asked you" over two lines beside a long question. So a label of a
       * few words never shrinks at all, and only a long one is left free to wrap.
       */}
      <span
        className={
          wraps
            ? "line-clamp-3 min-w-0 leading-6"
            : label.length <= SHORT_LABEL
              ? "shrink-0 whitespace-nowrap"
              : "min-w-0"
        }
        {...(announce ? { role: "status" } : {})}
      >
        {refused
          ? `Blocked: ${attempted ?? label}`
          : failed
            ? (failedLabel ?? `${label}, didn't work`)
            : interrupted
              ? `${attempted ?? label}, ${cutOffPhrase(cutOffWord)}`
              : notYet
                ? `${label}, not done yet`
                : byYou
                  ? `${label}, done by you`
                  : label}
      </span>
      {detail ? (
        <span
          className={
            saysWhy
              ? "min-w-0 break-words text-muted-foreground"
              : "min-w-0 shrink-[100] truncate text-muted-foreground"
          }
        >
          {detail}
        </span>
      ) : null}
      {/*
       * Said to a screen reader, which hears no shimmer: the same "In progress" a step in a list
       * says beside its label (`StepStatus`), on every line still running, whatever it does. Not on
       * a line that announces its label ("Thinking"), which already says it.
       */}
      {running && !announce ? (
        <span className="sr-only">In progress</span>
      ) : null}
    </span>
  );

  /*
   * Laid out as the summary of a line that opens is, so a line that comes to open once its step
   * is done (a page read, then the pages it read) does not move. As a block, a line with an icon
   * taller than its words sat two or three pixels lower than the same line opening to something.
   */
  if (!children) return <div className="my-1.5 flex min-w-0">{text}</div>;

  const remember = (event: SyntheticEvent<HTMLDetailsElement>) => {
    const open = event.currentTarget.open;
    contents.onToggle(event);
    setFolded(!open);
    if (!key) return;
    if (open) opened.add(key);
    else opened.delete(key);
  };

  const line = (
    <details
      className={`tool-line min-w-0 ${live ? "mt-1.5" : "my-1.5"}`}
      // Folded until the person opens it, and open again if it is drawn anew while they read it.
      open={key !== undefined && opened.has(key)}
      onToggle={remember}
    >
      {/*
       * Native <details> owns expansion because SDK tool renderers can be re-invoked independently
       * of this component's React state.
       */}
      {/*
       * A label of several lines (`wraps`): the chevron, the icons and the first line of words share
       * one row, 24 pixels tall, each centred in it, and the rest of the words run on under it.
       */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is its details' own control; the press only draws what it opens to (`useDrawnOnceOpened`). */}
      <summary
        className={`flex cursor-pointer list-none ${wraps ? "items-start" : "items-center"} gap-1.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
        onClick={drawnWhenOpened ? contents.onSummaryClick : undefined}
      >
        <span
          aria-hidden
          className={`tool-line-chevron shrink-0 text-muted-foreground motion-safe:transition-transform ${wraps ? "flex h-6 items-center" : ""}`}
        >
          <IconChevronRight className="size-3.5" />
        </span>
        {text}
      </summary>
      {/*
       * Headings are cut down to the size of the surrounding text. A tool result is markdown a
       * server wrote for a model, so its `#` is a section marker rather than a page title.
       */}
      {drawnWhenOpened && !contents.drawn ? null : (
        <div
          className={`mt-2 border-border border-l pl-3 text-xs ${bare ? "" : "max-h-80 overflow-auto"} [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium`}
        >
          {/* Always the provider, so a line that comes to draw once opened keeps its rows mounted. */}
          <DrawnWhenOpened.Provider
            value={atRestAbove || drawnWhenOpened === true}
          >
            {children}
          </DrawnWhenOpened.Provider>
        </div>
      )}
    </details>
  );
  /*
   * ONE TREE, WITH OR WITHOUT WHAT IS UNDER WAY. The line was its <details> alone, and wrapped in a
   * <div> only while something under way was drawn beneath it, so each time a step began or ended
   * beside another React drew the line anew: an app's logo under the pointer was replaced before
   * its name could show, and hovering a running line never named the app. The wrapper is always
   * there; without anything under way it has no margin of its own, so the line sits where it did.
   *
   * What is under way is shown only while folded: opened, the line's own rows say the same, and
   * nothing is said twice.
   */
  return (
    <div className={live ? "mb-1.5 min-w-0" : "min-w-0"}>
      {line}
      {live && folded ? <div className="mt-1">{live}</div> : null}
    </div>
  );
}
