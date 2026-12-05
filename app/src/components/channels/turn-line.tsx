import {
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconChevronRight } from "@/components/icons";
import { stepsIn, type TurnWork } from "@/components/tasks/turn-work";
import { FolderNamesContext } from "@/lib/folders/folder-steps";
import {
  AppMark,
  appOfCall,
  KeepChevronSlot,
  LineShowsApp,
  type StepDetails,
  StepIcon,
  stepDetails,
  stepsUnderWay,
  type TranscriptItem,
  useAppName,
  WorkingNow,
} from "./tool-activity";
import { chosenTurnLines, DrawnWhenOpened } from "./tool-line";

/*
 * A CONVERSATION'S TURN, ONE LINE FROM SEND TO DONE (`foldConversationTurn`).
 *
 * Filmed on a real run replayed at its own pace, the turn was drawn one way while the Bot worked and
 * rebuilt another way when it finished: a "Thinking" line that came and went between steps, each
 * step a line of its own styled by where it came from, a chevron that appeared and pushed a row
 * right, and at the end a "Worked through" line that swallowed the steps and moved above what the
 * Bot had said. Each frame was plausible; the turn, watched, was not.
 *
 * So the turn is one line, made when the person sends and never moved. It says what is happening:
 * "Thinking", "Working…", "Using Google Calendar…". While the Bot works it is open, and
 * each step and each thing the Bot says on the way is added beneath it, in order, every step on one
 * row grammar with its mark from the first frame. When the turn ends it folds up in place over what
 * it holds, once, and says what was done: "Google Calendar  Worked through 2 steps". The answer is
 * what is left beneath it. Opened again, it holds exactly the rows the person watched.
 */

/** Which turn lines the person opened or closed themselves, by turn, while the page is open. */
const chosen = chosenTurnLines;

/** How long the line takes to fold up over what it holds when its turn ends. */
const FOLD_MS = 260;

/** `done` once `animation` has finished, or once it should have, where nothing ever finishes it. */
function whenFolded(animation: Animation, done: () => void): void {
  let called = false;
  const once = () => {
    if (called) return;
    called = true;
    done();
  };
  animation.onfinish = once;
  setTimeout(once, FOLD_MS + 120);
}

/** The apps the steps in `items` are on, in the order they were first used. */
function appsIn(items: readonly TranscriptItem[]): string[] {
  const apps: string[] = [];
  for (const item of items) {
    const onApps =
      item.kind === "tool"
        ? [appOfCall(item.toolCall.function.name)]
        : item.kind === "tools"
          ? item.steps
              .map(stepDetails)
              .map((step) =>
                step.kind === "connector" ? step.appId : undefined,
              )
          : [];
    for (const app of onApps) if (app && !apps.includes(app)) apps.push(app);
  }
  return apps;
}

/** How many of the steps in `items` were blocked or didn't work, leaving out those in `skip`. */
function issuesIn(
  items: readonly TranscriptItem[],
  skip: ReadonlySet<string>,
): number {
  return items
    .flatMap((item) =>
      item.kind === "tools"
        ? item.steps.map(stepDetails)
        : item.kind === "tool"
          ? [stepDetails(item)]
          : [],
    )
    .filter((step) => (step.failed || step.refused) && !skip.has(step.id))
    .length;
}

/** A step's mark, bare and 16px: its app's logo, named on hover, or the icon for its kind. */
function MarkOf({ step }: { step: StepDetails }) {
  return step.kind === "connector" && step.appId ? (
    <AppMark appId={step.appId} name={step.connector ?? step.appId} />
  ) : (
    <StepIcon appId={step.appId} kind={step.kind} />
  );
}

const NOTHING_MENDED: ReadonlySet<string> = new Set();

export function TurnLine({
  work,
  reconnecting = false,
  mended = NOTHING_MENDED,
  children,
}: {
  work: TurnWork;
  /** Sends that delivered nothing and that the reply then made good (`mendedSends`). */
  mended?: ReadonlySet<string>;
  /** The Bot is waiting to reach its model again: the line says so, as "Thinking" did. */
  reconnecting?: boolean;
  /** The rows the line holds, drawn as they are on their own. */
  children: ReactNode;
}) {
  const folders = useContext(FolderNamesContext);
  const appName = useAppName();
  const items = work.rows.map((row) => row.item);
  const running = work.running;
  const underWay = running ? stepsUnderWay(items, folders, appName) : [];
  const current = underWay.at(-1);
  const subtasks = underWay.filter((step) => step.kind === "subtask").length;
  const apps = appsIn(items);
  const steps = stepsIn(work);
  /*
   * Every step that was blocked or didn't work is counted on the line once the turn is done (while
   * it runs, each row says its own). Only those nobody made good keep it open: a send made good a
   * moment later (`mendedSends`) is counted, as its quiet line counts it, and what came of it is the
   * file, in view under the line.
   */
  const failures = issuesIn(items, mended);
  const issues = running ? 0 : issuesIn(items, NOTHING_MENDED);

  /*
   * OPEN WHILE IT WORKS, FOLDED ONCE IT IS DONE, UNLESS THE PERSON SAID OTHERWISE. A turn with no
   * answer outside its line stays open: folded, nothing would be left to read under it. So does a
   * turn in which a step was blocked or didn't work: what went wrong stays in view, as a failed step
   * always has.
   */
  const key = work.id;
  const [open, setOpen] = useState(
    () => chosen.get(key) ?? (running || !work.answered || failures > 0),
  );
  const [drawn, setDrawn] = useState(open);
  /*
   * A TURN THAT TOOK NO STEPS LEAVES NO LINE. While the Bot thought and wrote, its line said so; once
   * the answer is in, there is nothing for it to hold, and it folds away the way a line folds over
   * its rows, so the answer rises into its place rather than jumping there. Read back, such a turn
   * has no line at all (`foldConversationTurn`), and this ends where that starts.
   */
  const empty = items.length === 0;
  const [gone, setGone] = useState(!running && empty);
  const whole = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const folding = useRef<Animation | null>(null);
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended) return;
    const still =
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (empty) {
      const line = whole.current;
      if (!line || still || typeof line.animate !== "function") {
        setGone(true);
        return;
      }
      line.style.overflow = "hidden";
      const away = line.animate(
        [
          { height: `${line.offsetHeight}px`, opacity: 1 },
          { height: "0px", opacity: 0 },
        ],
        {
          duration: FOLD_MS,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
          fill: "forwards",
        },
      );
      whenFolded(away, () => setGone(true));
      return;
    }
    if (chosen.has(key) || !work.answered || failures > 0) return;
    const element = body.current;
    if (!element || still || typeof element.animate !== "function") {
      setOpen(false);
      setDrawn(false);
      return;
    }
    /*
     * THE ONE MOTION IN A TURN. The rows fold up under the line, and the answer beneath rises with
     * them, because it is laid out under the box whose height this animates. Nothing is rebuilt: the
     * same line, the same rows, closed.
     */
    const animation = element.animate(
      [
        { height: `${element.offsetHeight}px`, opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      {
        duration: FOLD_MS,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
        fill: "forwards",
      },
    );
    folding.current = animation;
    /*
     * FOLDED, IT DRAWS NOTHING BENEATH IT, as every folded line doesn't (`useDrawnOnceOpened`): a
     * long turn's thousands of rows are let go once they are out of sight, and drawn again, at rest,
     * if the person opens it.
     */
    whenFolded(animation, () => {
      setOpen(false);
      setDrawn(false);
    });
  }, [running, key, work.answered, failures, empty]);
  // What the person chose is kept while the line is on the page, and goes with it.
  useEffect(() => () => void chosen.delete(key), [key]);
  // Held folded until the line is closed, then let go, so it never springs open for a frame.
  useLayoutEffect(() => {
    if (open) return;
    folding.current?.cancel();
    folding.current = null;
  }, [open]);

  const label = running
    ? reconnecting
      ? "Reconnecting…"
      : subtasks
        ? subtasks === 1
          ? "Working on a subtask…"
          : `Working on ${subtasks} subtasks…`
        : current
          ? current.kind === "connector" && current.connector
            ? `Using ${current.connector}…`
            : // The step's own row, right under the line, says what it is: not said twice.
              "Working…"
          : // The Bot's newest words are streaming in just below the line.
            work.answered
            ? "Writing…"
            : // As the conversation has always said it: the one word, no ellipsis.
              "Thinking"
    : steps === 0
      ? "Worked on it"
      : `Worked through ${steps} ${steps === 1 ? "step" : "steps"}`;
  const lead = !running && apps.length === 1 ? appName(apps[0] ?? "") : null;
  // After the app's name, what was done goes on in lower case: "Google Calendar  worked through 2 steps".
  const said = lead ? label.charAt(0).toLowerCase() + label.slice(1) : label;
  const [firstStep] = items.flatMap((item) =>
    item.kind === "tools"
      ? item.steps.map(stepDetails)
      : item.kind === "tool"
        ? [stepDetails(item)]
        : [],
  );
  /*
   * ONE MARK, ALWAYS 16PX AND BARE: the step under way's, and once the turn is done the logo of each
   * app it used, side by side. WHILE THE BOT THINKS, NONE: "Thinking" stands alone, as it always has
   * (a spark beside it was disliked), with the mark's room kept empty, so the words don't move when a
   * step's mark comes.
   */
  const noMark = <span aria-hidden className="size-4 shrink-0" />;
  const mark = running ? (
    current ? (
      <MarkOf step={current} />
    ) : (
      noMark
    )
  ) : apps.length ? (
    <span className="flex shrink-0 items-center gap-1">
      {apps.map((app) => (
        <AppMark appId={app} key={app} name={appName(app)} />
      ))}
    </span>
  ) : firstStep ? (
    <MarkOf step={firstStep} />
  ) : (
    noMark
  );

  const toggle = (event: SyntheticEvent<HTMLDetailsElement>) => {
    const now = event.currentTarget.open;
    if (now) setDrawn(true);
    setOpen(now);
  };

  // Its row stays, at no height, with the room under it taken back (`TurnLine`'s row in the transcript).
  if (gone) return <span data-turn-line-gone="" hidden />;

  return (
    // The gap to what is drawn under the line is its own, so folding away takes it too.
    <div className="pb-3" ref={whole}>
      <details
        className="tool-line min-w-0"
        data-running={running || undefined}
        data-slot="turn-line"
        onToggle={toggle}
        open={open}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is its details' own control; the press records that the person chose (`chosen`). */}
        <summary
          className="flex cursor-pointer list-none items-center gap-1.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={(event) => {
            const parent = event.currentTarget
              .parentElement as HTMLDetailsElement;
            chosen.set(key, !parent.open);
            setDrawn(true);
            folding.current?.cancel();
            folding.current = null;
          }}
        >
          {/*
           * THE CHEVRON'S PLACE IS KEPT BEFORE THERE IS ANYTHING TO OPEN, so the line's words do not
           * move when its first step arrives.
           */}
          <span
            aria-hidden
            className={`tool-line-chevron shrink-0 text-muted-foreground motion-safe:transition-transform ${
              items.length ? "" : "invisible"
            }`}
          >
            <IconChevronRight className="size-3.5" />
          </span>
          {/*
           * THE LINE'S WORDS LOOK AS "THINKING" ALWAYS HAS: small, muted, and shimmering across the
           * whole width of the line, as the conversation's own "Thinking" line did. Shimmered across
           * the words alone, the band never left them, and "Thinking" read as a different face.
           */}
          <span
            className={`flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground text-sm ${
              running ? "tool-line-running" : ""
            }`}
          >
            <span className="flex shrink-0 text-muted-foreground">{mark}</span>
            {lead ? (
              <span className="shrink-0 whitespace-nowrap">{lead}</span>
            ) : null}
            {/*
             * Told to a screen reader as it changes, since it hears no shimmer: what the Bot is doing,
             * as the "Thinking" line of its own did (`role="status"`: progress, not an interruption).
             */}
            <span className="shrink-0 whitespace-nowrap" role="status">
              {said}
            </span>
            {issues ? (
              <span className="truncate">
                {issues === 1 ? "1 issue" : `${issues} issues`}
              </span>
            ) : null}
          </span>
        </summary>
        {drawn && items.length ? (
          <div className="overflow-hidden" ref={body}>
            {/*
             * Every row at rest: a step joins the line as it starts, in its place, with no entrance of
             * its own, and the Bot's words that join it were already there, just below.
             */}
            <DrawnWhenOpened.Provider value>
              <LineShowsApp.Provider value={undefined}>
                <KeepChevronSlot.Provider value>
                  <div className="flex flex-col gap-3 pt-3 text-sm">
                    {children}
                  </div>
                </KeepChevronSlot.Provider>
              </LineShowsApp.Provider>
            </DrawnWhenOpened.Provider>
          </div>
        ) : null}
      </details>
      {/*
       * FOLDED WHILE IT WORKS, IT STILL SHOWS WHAT IS UNDER WAY. Closed by the person mid-turn, the
       * line keeps saying what each step under way is doing beneath it, a subtask with what it was
       * asked and the step it is on, so a long subtask never reads as a Bot that has stopped.
       */}
      {running && !open && underWay.length ? (
        <div className="mt-1">
          <WorkingNow steps={underWay} />
        </div>
      ) : null}
    </div>
  );
}
