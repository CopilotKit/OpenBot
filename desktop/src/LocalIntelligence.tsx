import { type ReactNode, useEffect, useRef, useState } from "react";
import { engineWaitMs } from "./CopilotKitAccount";
import { CopilotKitSignInWait } from "./CopilotKitSignInWait";
import { ExternalLink } from "./ExternalLink";
import {
  backEndWaitEnded,
  cancelLocalEval,
  chatGate,
  connectLocalEval,
  heldForRoom,
  type LocalConnection,
  LocalEvalError,
  type LocalFailure,
  type LocalReason,
  type LocalReport,
  type LocalTerms,
  licenceDue,
  localEvalDownload,
  localEvalRoom,
  localEvalSteps,
  localEvalTerms,
  localEvalUpdateStep,
  onInstalledRelease,
  renewLocalEval,
  runLocalEval,
  type Shortfall,
  setUpLocalEval,
  signInToCopilotKit,
  type UpdateState,
  updateStepSaid,
  wakeEngine,
} from "./localEvalCli";
import {
  engineTooSmallSaid,
  localReadiness,
  onInstalledReleaseSaid,
  podmanTooSmallSaid,
  resourcesShortSaid,
} from "./localReadiness";
import { PodmanTooSmall, usePodmanPlan } from "./PodmanTooSmall";
import {
  asProblem,
  Failure,
  type Problem,
  SetupHelp,
  TroubleshootingLogs,
} from "./Problem";
import { Lockup } from "./Sections";
import {
  type Downloads,
  type Progress,
  SetupProgress,
  StatusLine,
} from "./SetupProgress";
import { StartJourney } from "./StartJourney";

type Call<T> = { attempt: string; answer: Promise<T> };

/**
 * What Start OpenBot is given for a local stack: its addresses. The key is in the vault.
 *
 * `notice` when the back end is ready on the release it had and an update did not finish: said on
 * the running screen, and the person opens OpenBot from there.
 */
export type LocalStartable = {
  apiUrl: string;
  gatewayWsUrl: string;
  notice?: string;
};

/**
 * What became of one Start OpenBot.
 *
 * `deferred` is a Start that did not run yet because something else has to happen first, such as
 * the installation that Start found it needs. Whoever deferred it gives the go-ahead again once
 * that is done, so it is not a failure and is never said as one.
 *
 * `opening` is a Start whose window is becoming OpenBot (`handover.ts`): its rows stay as they are,
 * the last one running, until OpenBot's page replaces them.
 */
export type StartOutcome = "started" | "failed" | "deferred" | "opening";

/**
 * Between status checks while Intelligence reports that it is starting: about three minutes in
 * all, then the person is told and can check again.
 */
const POLL_DELAYS: number[] = [2_000, 4_000, 8_000, ...Array(12).fill(15_000)];

/** While a status call has run out of time and the wait asks again. */
export const BACKEND_SLOW_SAID =
  "OpenBot's services are slow to answer. OpenBot keeps checking.";
/** When no status call answered before the wait's checks ran out. */
export const BACKEND_SILENT_SAID =
  "OpenBot's services didn't answer in time. Retry to check again.";

/** How often a running setup or update asks how far its download has got. */
const DOWNLOAD_EVERY_MS = 1_000;

/**
 * How often a setup paused for room on its drive looks again, as the downloads behind it do
 * (`early_downloads::wait_for_room`).
 */
export const ROOM_EVERY_MS = 10_000;

/**
 * What the Start row says when OpenBot's own start failed. The sequence knows only that it failed:
 * the window holds the native problem that says why, and shows it in its place (`startFailed`).
 */
export const START_FAILED_SAID = "OpenBot did not start.";

/**
 * The problem a stopped Start failed with, folded into the sequence that stopped on it: the
 * native problem `start` reported, when the sequence knows only that Start failed. Shown once, as
 * the sequence's own failure with its Retry, the screen's logs in its card, and no row saying
 * "OpenBot did not start." beside it. Every screen Start runs on reads it from here.
 */
export function startFailed(
  sequence: LocalSequence,
  native: Problem | null,
): Problem | null {
  return native &&
    sequence.at === "start" &&
    sequence.stopped &&
    !sequence.problem &&
    sequence.blocked?.said === START_FAILED_SAID
    ? native
    : null;
}

const unreadable: Problem = {
  said: "OpenBot got an answer it couldn't read. Retry. If it happens again, copy the logs below.",
};

type Phase = "setup" | "connect" | "wait" | "start";

/*
 * In the person's words: the back end, its releases and the CLI are the log's business. Every row
 * says what OpenBot is doing for them, and the running one how far along it is ("Step 3 of 4").
 */
const PHASES: [Phase, string][] = [
  ["setup", "Setting up OpenBot"],
  ["connect", "Connecting OpenBot"],
  ["wait", "Getting OpenBot ready"],
  // Not "Starting OpenBot": that is the screen's own heading.
  ["start", "Opening OpenBot"],
];

/**
 * The rows as a first run's Finishing setup says them. There OpenBot opens only on Open OpenBot,
 * once it is up, so its last row is "Starting OpenBot", which is not that screen's heading.
 */
export function firstRunRows(sequence: LocalSequence): LocalSequence {
  return {
    ...sequence,
    steps: sequence.steps.map((row) =>
      row.step === "Opening OpenBot"
        ? { ...row, step: "Starting OpenBot" }
        : row,
    ),
  };
}

/** The readiness sentence for one CLI answer or failure category. */
function said(intelligence: LocalReport | LocalFailure): string {
  return localReadiness({
    runtime: "unknown",
    intelligence,
    openBot: "unknown",
    provider: "unvalidated",
  }).intelligence.said;
}

function connectionSaid(answered: LocalConnection): string {
  // A conflict has no reason of its own, so it is said in this window's words.
  if (answered.conflicted) {
    return "Settings OpenBot saved were changed since, so it didn't connect. Retry, or repair the installation.";
  }
  return said({
    outcome: answered.outcome,
    stack: answered.stack,
    reason: answered.reason,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    checksPassed: false,
  });
}

function isReady(report: LocalReport): boolean {
  return chatGate({
    intelligence: report,
    openBot: "connected",
    provider: "validated",
  }).open;
}

/*
 * A back end that runs but does not answer yet because some of its services are still coming up:
 * `degraded`, its checks failing, and a service the CLI saw running or pending but not ready. It
 * gets there on its own, so it is waited on like one that says `starting`. Found in a dogfooding
 * report on a Mac: the server stopped mid-use, and on Retry six of eight services were ready and
 * the other two were running but not ready yet. The window gave up on the first answer.
 *
 * Not a back end with a disk OpenBot found short (`shortfall`), or with an update on record: those
 * do not come back by themselves, and their rows say what to do. Not one the CLI did not say the
 * services of, as an older one does not: nothing says it is on its way.
 */
/**
 * Degraded with nothing that waiting will not change: no reason, no shortfall, no update on record,
 * and a licence that is valid or not said. What a backend still coming up, or coming back from a
 * slow spell, reports while its checks catch up.
 */
function degradedWhileStarting(report: LocalReport): boolean {
  return !(
    report.outcome !== "completed" ||
    report.reason !== null ||
    report.readiness !== "degraded" ||
    report.checksPassed === true ||
    report.shortfall ||
    (report.licence !== "valid" && report.licence !== "unknown") ||
    report.stack?.unfinishedUpdate
  );
}

function servicesComingUp(report: LocalReport): boolean {
  if (!degradedWhileStarting(report)) return false;
  return (report.stack?.observed?.services ?? []).some(
    (service) =>
      !service.ready &&
      (service.phase === "Running" || service.phase === "Pending"),
  );
}

type State = {
  at: Phase | null;
  running: boolean;
  /** When the current row began, so its elapsed time survives a change of screen. */
  since: number | null;
  /**
   * Why the sequence stopped. `shortfall` with `resources-short`: what the CLI found short, so the
   * window can offer to make a Podman machine bigger (`PodmanTooSmall`).
   */
  blocked: {
    said: string;
    reason: LocalReason | null;
    shortfall?: Shortfall;
    /** Stopped renewing the evaluation licence, which has ended: what the person does renews it. */
    renewal?: boolean;
    /**
     * The person pressed Accept and renew, and the CopilotKit sign-in had ended: the sign-in starts
     * at once, and the renewal carries on with their acceptance once it is done.
     */
    signInNow?: boolean;
    /**
     * With `other-organization` or `licence-unverified`: the organization the licence belongs to,
     * and the one the CopilotKit sign-in is in now, by name, when the native side knew them.
     */
    licenceOrganization?: string;
    signedInOrganization?: string;
  } | null;
  problem: Problem | null;
  /**
   * The agreement version setup was given and still answered "acceptance required" to. The CLI
   * refuses an acceptance it believes a coding agent passed on, so offering the same Accept again
   * would only loop.
   */
  refused: string | null;
  /** What the running row is doing, when it says more than its label. */
  detail: string | null;
  /** How much of the back end's download has arrived, while OpenBot downloads it. */
  download: Downloads | null;
  /**
   * The back end could not be updated to the release this app installs. Said, and not a stop: the
   * release it had is still there and still runs.
   */
  updateFailed: string | null;
  /**
   * The update that failed left the back end not working (`leftNotWorking`): the one case its row
   * says Failed. Otherwise it is a note on the row, under a Start that carries on.
   */
  updateBroke: boolean;
  /** The phase this run began at, and when: the whole journey on screen counts from here. */
  began: Phase | null;
  runSince: number | null;
  /** The CLI's steps the running setup or update has finished (`local_eval_steps`), and which. */
  trail: string[];
  trailKind: "setup" | "update" | null;
  /** When the running setup or update began. */
  trailSince: number | null;
  /** This run updated the back end, or is updating it now. */
  updating: boolean;
  /** Of the back end's services, how many the last status said were ready. */
  services: { ready: number; total: number } | null;
  /**
   * The setup is paused until the drive that holds the engine's disk has room, in the account
   * step's words. Not a stop: it looks again every few seconds and on Try again, and sets up by
   * itself once there is room. On Windows G it was said as a red "Setup stopped" with logs, and
   * waited for Retry after the space was freed.
   */
  held: string | null;
  /**
   * The person's last press (Retry, Sign in, Accept) ended exactly where it began: the same stop,
   * for the same reason. Said with the next step, never drawn again as if nothing happened. On a Mac
   * on 1.2.24, Sign in to the licence's organization redrew the same card four times, and the
   * person read it as a button that did nothing. How many presses in a row did, 0 for none, so a
   * second press says so too.
   */
  again: number;
};

const idle: State = {
  at: null,
  running: false,
  since: null,
  blocked: null,
  problem: null,
  refused: null,
  detail: null,
  download: null,
  updateFailed: null,
  updateBroke: false,
  began: null,
  runSince: null,
  trail: [],
  trailKind: null,
  trailSince: null,
  updating: false,
  services: null,
  held: null,
  again: 0,
};

/** A stop, by what the person reads and can do about it, to tell a press that changed nothing. */
function stopKey(state: State): string | null {
  if (state.running || state.at === null) return null;
  if (state.blocked === null && state.problem === null) return null;
  return JSON.stringify([
    state.at,
    state.blocked?.said ?? null,
    state.blocked?.reason ?? null,
    state.blocked?.licenceOrganization ?? null,
    state.blocked?.signedInOrganization ?? null,
    state.problem?.said ?? null,
  ]);
}

/**
 * The row an update of the back end that did not happen is said on, under the back end's row. Named
 * by the part, as the Status window and Quit name it: OpenBot's own update has a row of its own, and
 * on Windows K the two read as one, "Updating OpenBot · Failed" over a Start still updating OpenBot.
 */
const UPDATING = "Updating OpenBot's services";

/**
 * The back end's row while it updates. How long it takes and what it is doing now are the
 * journey's (`StartJourney`): the row says only what this part is, and that nothing is lost.
 */
export const UPDATING_SAID =
  "Updating OpenBot. Your Bots and data stay as they are.";

/** The start's row while Start updates OpenBot itself (`upgrade::now_said`). */
export const RELEASE_SAID =
  "Updating OpenBot. Your Bots, sign-ins and data stay as they are.";

/**
 * What the shell proved about the person's data once an interrupted update was put back
 * (`upgrade::DataKept`). Never said before it says so.
 */
export type DataKept = "nothing-lost" | "as-before";

export const INTERRUPTED_SAID =
  "Your last update was interrupted. OpenBot is finishing it now and opens by itself when it's ready.";

const DATA_KEPT_SAID: Record<DataKept, string> = {
  "nothing-lost":
    "Nothing was lost. Your Bots, sign-ins and data stay as they are.",
  "as-before":
    "Your Bots, sign-ins and data are as they were before the update.",
};

/**
 * An update that failed, and where it stopped once the CLI's record says (`failedStep`), in plain
 * words. The step's own name and the releases are in the log (`log_update_due`). Its data is kept
 * either way: `local update` never deletes it, and the next Start repairs what a stopped update left
 * and tries again.
 *
 * `runsWhatItHad` false when the update left the back end not working (paused services): then it
 * does not run the version it had, and Retry is what tries the update again.
 *
 * Not a failure of the Start when they run the version they had: OpenBot starts on it, and the
 * next Start tries the update again. A refusal before it began counts the same, `release_unavailable`
 * included: the CLI could not get the release this app installs (its download was out of reach on
 * Windows K), not that there was no newer one, which the status had already said there was.
 */
function updateFailedSaid(step: string | null, runsWhatItHad = true): string {
  const where = step
    ? ` The update stopped while ${updateStepSaid(step)}.`
    : "";
  if (!runsWhatItHad)
    return `OpenBot's services couldn't finish updating.${where} Your data is kept. Retry to try the update again.`;
  return step
    ? `OpenBot's services couldn't finish updating, so they run the version they had.${where} Your data is kept, and OpenBot tries again the next time it starts.`
    : "OpenBot's services couldn't update, so they run the version they had. Your data is kept, and OpenBot tries again the next time it starts.";
}

/** What renewing an ended licence asks of the person, with a card of its own (`LocalNeeds`). */
export type RenewalAsks =
  | "eula-acceptance-required"
  | "authentication-required"
  | "other-organization"
  | "licence-unverified";

/**
 * An ended licence that OpenBot could not renew by itself, in the person's words. The agreement,
 * the sign-in and a licence for another organization have their own card under the row, which says
 * what to do (`LocalNeeds`). A licence the licence service would not renew says to get help: Retry
 * would send the same licence and get the same answer. Anything else is Retry, which renews again.
 */
export function licenceEndedSaid(
  asks: RenewalAsks | null,
  failure: LocalFailure | null = null,
): string {
  if (asks === "licence-unverified")
    return "Your OpenBot license has ended, and OpenBot couldn't renew it. Get setup help, and include the logs below.";
  if (asks)
    return "Your OpenBot license has ended. Your Bots and data stay as they are.";
  return failure === "timeout"
    ? "Your OpenBot license has ended, and renewing it took too long. Retry."
    : "Your OpenBot license has ended, and OpenBot couldn't renew it. Retry. If it happens again, copy the logs below.";
}

/** An update of the back end that stopped downloading: they run the version they had. */
const UPDATE_STALLED_SAID =
  "The update of OpenBot's services stopped downloading, so they run the version they had. OpenBot picks up the download the next time it starts.";

/**
 * An update that failed after it began updating the data (`UpdateState`), said in place of "so they
 * run the version they had", which is no longer true. `migrated`: the data is on the new release,
 * and only the new services' start did not finish. `migrating`: it stopped part-way through the
 * data. Either way `local update` resumes from the record, and the next Start runs it.
 *
 * Found on a Mac, rc.11 to rc.13: the CLI was stopped at `migrated` and the repair after it failed.
 * The row said the services ran the version they had; the next launch finished the update.
 */
const UPDATE_PAST_DATA_SAID: Partial<Record<UpdateState, string>> = {
  migrated:
    "The update of OpenBot's services didn't finish starting. Your data is kept, and OpenBot finishes the update the next time it starts.",
  migrating:
    "The update of OpenBot's services stopped while updating your data. Your data is kept, and OpenBot picks up the update the next time it starts.",
};

/** The note on the update's row: nothing was updated, or the update began and did not finish. */
function updateNote(said: string): string {
  return Object.values(UPDATE_PAST_DATA_SAID).includes(said)
    ? "Not finished"
    : "Not updated";
}

export type LocalSequence = State & {
  /** Set up, connected and reported ready and valid, and waiting for the go-ahead to start. */
  ready: boolean;
  /** Stopped at its row with a reason; Retry resumes there. */
  stopped: boolean;
  steps: Progress[];
  /** Runs set up, connect and wait, and stops before Start. */
  prepare: () => void;
  /** The go-ahead: runs what is left and starts OpenBot once Intelligence is ready. */
  start: () => void;
  retry: () => void;
  /** While the setup is paused for room: look again now. */
  tryAgain: () => void;
  /** The person accepted this agreement version in the window: set up again with it. */
  acceptTerms: (version: string) => void;
  /** Stops the running CLI call and says so. */
  cancel: () => void;
  /** Forgets the rows, as after Stop OpenBot. */
  reset: () => void;
  /** The backend is gone (`stack-lost`): forget it and set OpenBot up again from the start. */
  startFresh: () => void;
};

/**
 * Intelligence on this computer, run by the Intelligence CLI, then OpenBot started against it.
 *
 * Held by the window rather than by a screen, so moving between screens never cancels it. Four
 * steps, each idempotent, run in order without a button: set up, connect (the installation is the
 * consent, and the native side keeps the key the CLI wrote), wait until the CLI itself reports
 * readiness "ready" and licence "valid", then start OpenBot. `prepare` runs the first three while
 * the person chooses an AI provider; Start waits for `start`. A recorded, connected stack starts
 * at waiting. A step that is blocked or fails stops there with its reason, and Retry resumes at
 * that step. A CLI that does not report ready and valid never reaches Start.
 */
export function useLocalSequence({
  root,
  stack,
  connected = false,
  onStart,
  onRecorded = () => {},
  onForgotten = () => {},
  installAgain = async () => true,
  pollDelays = POLL_DELAYS,
  roomEveryMs = ROOM_EVERY_MS,
}: {
  root: string;
  stack: string | null;
  /** OpenBot already holds the key `local connect` gave it for this stack. */
  connected?: boolean;
  /** Starts OpenBot against the stack, or says it failed or was deferred. */
  onStart: (startable: LocalStartable) => Promise<StartOutcome>;
  /** A stack was set up, or connected. */
  onRecorded?: (stack: string, connected: boolean) => void;
  /** The recorded stack is gone and is no longer OpenBot's: set up from the start (`startFresh`). */
  onForgotten?: () => void;
  /**
   * Start fresh installs OpenBot's own software again before it sets up: the backend went with
   * OpenBot's machine, and a machine made again has none of it. False when the install did not
   * finish, which the window says.
   */
  installAgain?: () => Promise<boolean>;
  pollDelays?: number[];
  /** How often a setup paused for room looks again (`ROOM_EVERY_MS`). */
  roomEveryMs?: number;
}): LocalSequence {
  const [state, setState] = useState<State>(idle);
  const now = useRef(state);
  const latest = useRef({
    root,
    stack,
    connected,
    onStart,
    onRecorded,
    onForgotten,
    installAgain,
  });
  latest.current = {
    root,
    stack,
    connected,
    onStart,
    onRecorded,
    onForgotten,
    installAgain,
  };
  // Bumped to stop a run: by Cancel, by leaving, and by any newer run.
  const generation = useRef(0);
  const attempt = useRef<string | null>(null);
  const wake = useRef<(() => void) | null>(null);
  /** While the setup is paused for room: ends the wait before the next look, for Try again. */
  const lookNow = useRef<(() => void) | null>(null);
  const queued = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startable = useRef<LocalStartable | null>(null);
  // Start OpenBot once Intelligence is ready. Spent when it starts.
  const go = useRef(false);
  // The agreement version the person accepted, carried to the next setup and spent once it works.
  const accepted = useRef<string | null>(null);

  // The stop the person's last press began from, until the run it started stops again.
  // With how many presses before it had already ended there.
  const pressedFrom = useRef<{ stop: string; again: number } | null>(null);

  function update(patch: Partial<State>) {
    now.current = { ...now.current, ...patch };
    const stoppedAt = stopKey(now.current);
    const pressed = pressedFrom.current;
    if (pressed && stoppedAt !== null) {
      now.current.again = stoppedAt === pressed.stop ? pressed.again + 1 : 0;
      pressedFrom.current = null;
    }
    setState(now.current);
  }

  function halt() {
    generation.current += 1;
    wake.current?.();
    lookNow.current?.();
    if (queued.current !== null) clearTimeout(queued.current);
    queued.current = null;
    const inFlight = attempt.current;
    attempt.current = null;
    if (inFlight) void cancelLocalEval(inFlight);
  }

  // Closing the window stops whatever is running, the CLI call included.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on leaving.
  useEffect(() => halt, []);

  /** Runs one call; a failure category or a problem stops the step. */
  async function call<T>(started: Call<T>, token: number): Promise<T | null> {
    attempt.current = started.attempt;
    try {
      const value = await started.answer;
      return generation.current === token ? value : null;
    } catch (error) {
      if (generation.current !== token) return null;
      if (error instanceof LocalEvalError) {
        if (error.category === "unrecognized") update({ problem: unreadable });
        else update({ blocked: { said: said(error.category), reason: null } });
      } else {
        update({ problem: asProblem(error) });
      }
      return null;
    } finally {
      if (attempt.current === started.attempt) attempt.current = null;
    }
  }

  /**
   * While `attempt` runs, how much of the back end's download has arrived, so a slow line can be
   * told from a stuck one: the Start journey's bar counts it (`StartJourney`), and a screen about
   * something else says it in its own row (`LocalStatus`). OpenBot downloads the images before the
   * CLI pulls them. Returns what stops it.
   */
  function followDownload(attempt: string, token: number): () => void {
    let following = true;
    let shown = false;
    let next: ReturnType<typeof setTimeout> | null = null;
    // The first answer with bytes in it, so the speed so far can say how long is left.
    let first: { at: number; bytes: number } | null = null;
    /*
     * Only while the run it reports on is current. Halting it (the window closed, or Cancel) only asks the CLI to stop,
     * and the call it followed settles once the CLI has, so a poll that waited for that went on asking every second from
     * a window no longer there.
     */
    const current = () => following && generation.current === token;
    const ask = () => {
      if (!current()) return;
      localEvalDownload(attempt)
        .then(
          (found) => {
            if (!current()) return;
            if (found) {
              shown = true;
              const at = Date.now();
              first ??= { at, bytes: found.done };
              const seconds = (at - first.at) / 1000;
              update({
                download: {
                  bytes: found.done,
                  size: found.total,
                  ...(seconds >= 3 && found.done > first.bytes
                    ? { bytesPerSecond: (found.done - first.bytes) / seconds }
                    : {}),
                },
              });
            } else if (shown) {
              shown = false;
              update({ download: null });
            }
          },
          () => {},
        )
        .finally(() => {
          if (current()) next = setTimeout(ask, DOWNLOAD_EVERY_MS);
        });
    };
    ask();
    return () => {
      following = false;
      if (next) clearTimeout(next);
      if (shown && generation.current === token) update({ download: null });
    };
  }

  /**
   * While `attempt` runs, which of the CLI's steps it has finished, so the screen can say what it
   * is doing now and how far along it is (`journey.ts`). Returns what stops it.
   */
  function followSteps(
    attempt: string,
    token: number,
    kind: "setup" | "update",
  ): () => void {
    let following = true;
    let next: ReturnType<typeof setTimeout> | null = null;
    const current = () => following && generation.current === token;
    update({ trail: [], trailKind: kind, trailSince: Date.now() });
    const ask = () => {
      if (!current()) return;
      localEvalSteps(attempt)
        .then(
          (found) => {
            // Every answer, so what is said and the time left move on while a step runs.
            if (current() && found) update({ trail: found.ended });
          },
          () => {},
        )
        .finally(() => {
          if (current()) next = setTimeout(ask, DOWNLOAD_EVERY_MS);
        });
    };
    ask();
    return () => {
      following = false;
      if (next) clearTimeout(next);
    };
  }

  function pause(ms: number, token: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        wake.current = null;
        resolve(generation.current === token);
      }, ms);
      wake.current = () => {
        clearTimeout(timer);
        wake.current = null;
        resolve(false);
      };
    });
  }

  /**
   * Until the drive that holds the engine's disk has room for a setup it did not start: looks every
   * `ROOM_EVERY_MS`, or at once on Try again, and says the newest figures meanwhile. False when the
   * run was stopped.
   */
  async function waitForRoom(token: number): Promise<boolean> {
    for (;;) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, roomEveryMs);
        lookNow.current = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      lookNow.current = null;
      if (generation.current !== token) return false;
      const short = await localEvalRoom();
      if (generation.current !== token) return false;
      if (!short) return true;
      update({ held: engineTooSmallSaid(short) });
    }
  }

  /**
   * Install the release this app's CLI installs over a stack an older app set up, with the CLI's
   * own `local update`, which keeps the stack's data and app connections. Once per wait. A failure
   * is said and does not stop the sequence: the release the stack had is still there, and OpenBot
   * starts on it. False only when the run was stopped meanwhile.
   */
  async function updateIntelligence(
    id: string,
    token: number,
  ): Promise<boolean> {
    // The releases it updates from and to are in the log (`log_update_due`), not on the screen.
    const updating = UPDATING_SAID;
    update({ detail: updating, download: null, updating: true });
    const started = runLocalEval("update", id);
    attempt.current = started.attempt;
    const unfollowTrail = followSteps(started.attempt, token, "update");
    const unfollow = followDownload(started.attempt, token);
    const unfollowSteps = followUpdateSteps(started.attempt, token, updating);
    let updated = false;
    let stalled = false;
    // Not started, for lack of room (`local_eval::update_room`): nothing changed, and the run stops
    // here with what is short, before OpenBot's own update.
    let short: Shortfall | null = null;
    try {
      const answer = await started.report;
      updated = answer.outcome === "completed";
      if (
        answer.reason === "resources-short" &&
        answer.shortfall?.updating === true
      ) {
        short = answer.shortfall;
      }
    } catch (error) {
      updated = false;
      stalled =
        error instanceof LocalEvalError &&
        error.category === "download-stalled";
    } finally {
      unfollowTrail();
      unfollowSteps();
      unfollow();
      if (attempt.current === started.attempt) attempt.current = null;
    }
    // The update is done; its services coming up is the wait's, counted from here.
    if (generation.current === token)
      update({ trailKind: null, since: Date.now() });
    if (generation.current !== token) return false;
    if (short) {
      update({
        detail: null,
        download: null,
        updating: false,
        running: false,
        blocked: {
          said: resourcesShortSaid(short),
          reason: "resources-short",
          shortfall: short,
        },
      });
      return false;
    }
    update({
      detail: null,
      download: null,
      updateFailed: updated
        ? null
        : stalled
          ? UPDATE_STALLED_SAID
          : updateFailedSaid(null),
      updateBroke: false,
    });
    return true;
  }

  /**
   * While the update `attempt` runs, a Job of it that failed, said on its row at once rather than
   * ten minutes later, when the CLI gives up waiting on it. Which step it is in and how far along
   * it is are the journey's (`StartJourney`). Returns what stops it.
   */
  function followUpdateSteps(
    attempt: string,
    token: number,
    updating: string,
  ): () => void {
    let following = true;
    let next: ReturnType<typeof setTimeout> | null = null;
    const current = () => following && generation.current === token;
    const ask = () => {
      if (!current()) return;
      localEvalUpdateStep(attempt)
        .then(
          (found) => {
            if (!current() || !found?.failedJob) return;
            // The Job's name is in the log (`watch_jobs`).
            update({
              detail: `${updating} Part of the update didn't work, so it will stop. OpenBot waits up to 10 minutes for it first. Your data is kept.`,
            });
          },
          () => {},
        )
        .finally(() => {
          if (current()) next = setTimeout(ask, DOWNLOAD_EVERY_MS);
        });
    };
    ask();
    return () => {
      following = false;
      if (next) clearTimeout(next);
    };
  }

  /**
   * Renews the evaluation licence of stack `id`, which has ended (`expired`) or ends within 14 days
   * (`soon`). The licence lasts 30 days, and CopilotKit renews one it issued even after it ended.
   *
   * Asked with no agreement first, which renews only where CopilotKit asks for no acceptance, the
   * way a signed-in app refreshes its access without asking (Claude Code's sign-in, JetBrains'
   * licence). Where it does ask, renewal takes the person's own acceptance each time, as setup
   * does: a licence that has ended stops here with the agreement and Accept and renew, or with
   * Sign in when the CopilotKit sign-in has ended, and that action renews. A licence that is still
   * valid is not a stop: OpenBot starts, and its page says the licence ends soon, with Renew.
   *
   * Before this an ended licence was a dead end: the row said it had expired, and Retry read the
   * same licence again (a dogfooding Mac, 1.2.7 to 1.2.18).
   */
  async function renewLicence(
    id: string,
    token: number,
    due: "expired" | "soon",
  ): Promise<"renewed" | "later" | "stopped"> {
    const carried = accepted.current;
    const started = renewLocalEval(id, carried);
    attempt.current = started.attempt;
    let renewal: LocalReport | null = null;
    let failed: LocalEvalError | null = null;
    try {
      renewal = await started.report;
    } catch (error) {
      failed =
        error instanceof LocalEvalError
          ? error
          : new LocalEvalError("unrecognized");
    } finally {
      if (attempt.current === started.attempt) attempt.current = null;
    }
    if (generation.current !== token) return "stopped";
    if (renewal?.outcome === "completed") {
      accepted.current = null;
      update({ refused: null });
      return "renewed";
    }
    if (due === "soon") return "later";
    const reason = renewal?.reason ?? null;
    const asks: RenewalAsks | null =
      reason === "eula-acceptance-required" ||
      reason === "authentication-required" ||
      reason === "other-organization" ||
      reason === "licence-unverified"
        ? reason
        : null;
    const ended = licenceEndedSaid(
      asks,
      failed && failed.category !== "unrecognized" ? failed.category : null,
    );
    backEndWaitEnded(ended);
    update({
      refused: reason === "eula-acceptance-required" ? carried : null,
      blocked: {
        said: ended,
        reason: asks,
        renewal: true,
        // One press: the person already said renew. Their acceptance is kept (`accepted`).
        signInNow: carried !== null && reason === "authentication-required",
        licenceOrganization: renewal?.licenceOrganization,
        signedInOrganization: renewal?.signedInOrganization,
      },
    });
    return "stopped";
  }

  /**
   * Status until the CLI reports ready and valid, or anything that waiting will not change.
   * Only "starting" is waited on, and a back end whose services are still coming up
   * (`servicesComingUp`): unknown is what an older CLI always says. A stopped stack is
   * started once, as its own readiness row offers.
   */
  async function waitForReady(
    id: string,
    token: number,
  ): Promise<LocalStartable | null> {
    const report = (action: "status" | "start") => {
      const started = runLocalEval(action, id);
      return call({ attempt: started.attempt, answer: started.report }, token);
    };
    const stuck = (found: LocalReport) => {
      if (generation.current === token) {
        backEndWaitEnded(said(found));
        update({ blocked: { said: said(found), reason: found.reason } });
      }
      return null;
    };
    let startedIntelligence = false;
    let updatedIntelligence = false;
    // Once per wait, so a renewal that keeps failing stops at its row; Retry renews again.
    let renewedLicence = false;
    // The update ran on a stack found stopped. It starts the cluster itself, so the release the
    // stack had comes back up after a failed one, and is waited on like a stack that is starting.
    // Not one found degraded: its cluster was already up, and nothing on it comes back by itself
    // after the update fails again, so waiting would only run out the clock.
    let woken = false;
    // The release an update that just failed was moving to, until the next answer says where.
    let failedTo: string | null = null;
    /*
     * A status call that runs out of time is a backend slow to answer, not a setup that failed.
     * Found in a dogfooding report: the container engine stalled for a few minutes, the CLI's
     * service listing took 115 seconds, and the one status call ran out at its 120-second limit.
     * The window took that single call as the whole setup timing out, stopped at the first check
     * and said "took too long to set up". Retry four minutes later answered in a tenth of a second.
     * So it is asked again on the wait's own schedule, like a backend still starting.
     */
    const status = () => {
      const started = runLocalEval("status", id);
      const answer = started.report.catch((error: unknown) => {
        if (error instanceof LocalEvalError && error.category === "timeout")
          return "timeout" as const;
        throw error;
      });
      return call({ attempt: started.attempt, answer }, token);
    };
    let slow = false;
    // Whether any status call in this wait ran out of time. A backend coming back from a slow spell
    // says degraded while its checks catch up: found on the Windows pass of this fix, after the
    // backend's CPU was held back for four and a half minutes, the first answer was degraded and
    // the wait ended at once with "OpenBot is running but not working properly".
    let wasSlow = false;
    for (let tries = 0; ; tries += 1) {
      const found = await status();
      if (!found) return null;
      if (found === "timeout") {
        if (tries >= pollDelays.length) {
          // The log says how long it waited and that the last call ran out of time.
          backEndWaitEnded(BACKEND_SILENT_SAID);
          update({
            detail: null,
            blocked: { said: BACKEND_SILENT_SAID, reason: null },
          });
          return null;
        }
        slow = true;
        wasSlow = true;
        update({ detail: BACKEND_SLOW_SAID });
        if (!(await pause(pollDelays[tries], token))) return null;
        continue;
      }
      if (slow) {
        slow = false;
        update({ detail: null });
      }
      // How many of its services are up: how far along the back end's start is.
      const services = found.stack?.observed?.services;
      if (services?.length)
        update({
          services: {
            ready: services.filter((service) => service.ready).length,
            total: services.length,
          },
        });
      // A licence that has ended, or ends within 14 days, is renewed before anything else: a stack
      // stopped with an ended licence starts with the new one, which `local start` applies.
      const due = licenceDue(found);
      if (due && !renewedLicence) {
        renewedLicence = true;
        const renewed = await renewLicence(id, token, due);
        if (renewed === "stopped") return null;
        if (renewed === "renewed") continue;
      }
      const unfinished = found.stack?.unfinishedUpdate ?? null;
      const kept = onInstalledRelease(found);
      /*
       * A stack an older app set up runs an older release than this app installs: updated once,
       * before OpenBot starts on it, so OpenBot runs on the release it was built with.
       *
       * ONLY ONCE IT IS UP. The CLI's update rolls the running stack forward and waits for each
       * service to come back (`kubectl rollout status`, three minutes). On a stack Quit had stopped
       * there is nothing running to roll, the wait ran out, and the update failed every time; on the
       * same stack started first it finished in 86 seconds. So a stopped stack is started below as
       * usual, and the update runs on the next answer, when it reports ready.
       *
       * AN UPDATE THAT DID NOT FINISH is tried again the same way, on a stack ready on the release
       * it had. On a stopped or degraded one too: the CLI refuses `start` while the update is on
       * record, so `local update` is the only call that gets the stack going again. On a stopped
       * stack it starts the cluster itself. A degraded one is what an update leaves when it fails
       * after pausing the services (`update-quiesce`): running, its checks failing, and nothing but
       * the update will bring them back. Found in a dogfooding report, rc.10 to rc.11 stopped at
       * `dependencies-install`, where every Retry asked for status once and gave up. A stack still
       * on the release it had (`kept`) is one of these degraded ones.
       *
       * Once per wait (`updatedIntelligence`), so an update that keeps failing stops at its row
       * rather than looping; Retry is the next attempt.
       *
       * Not on a degraded stack whose disk OpenBot found short, or still recovering from being
       * short (`shortfall`): the update downloads the new release's images and fails there again,
       * after up to ten minutes. The row says to free space, and the Retry after that updates.
       */
      if (
        found.updateTo &&
        found.stack &&
        !updatedIntelligence &&
        (found.readiness === "ready" ||
          (unfinished !== null &&
            (found.readiness === "stopped" ||
              (found.readiness === "degraded" && !found.shortfall))))
      ) {
        updatedIntelligence = true;
        woken = found.readiness === "stopped";
        const going = await updateIntelligence(id, token);
        if (!going) return null;
        if (now.current.updateFailed === updateFailedSaid(null)) {
          failedTo = found.updateTo;
        }
        continue;
      }
      // Where the update that just failed stopped, from the record the CLI kept of it.
      const failedStep = unfinished?.failedStep;
      // A stack the failed update left degraded, its checks failing, does not run the version it
      // had: its services stay paused until an update finishes. Not one it woke, which comes back
      // up on that version.
      const leftNotWorking =
        failedTo !== null &&
        !woken &&
        found.readiness === "degraded" &&
        found.checksPassed !== true;
      // An update that got as far as the data does not leave the version they had.
      const pastData =
        !leftNotWorking && unfinished?.state
          ? UPDATE_PAST_DATA_SAID[unfinished.state]
          : undefined;
      if (failedTo && pastData) {
        update({ updateFailed: pastData, updateBroke: false });
      } else if (failedTo && (failedStep || leftNotWorking)) {
        update({
          updateFailed: updateFailedSaid(failedStep ?? null, !leftNotWorking),
          updateBroke: leftNotWorking,
        });
      }
      /*
       * Kept while the back end still says `starting`, and with the update on record: whether it
       * runs the version it had is known only once it settles. Found on Windows: an update stopped
       * after pausing the services, the first answer after it said `starting` and the next
       * `degraded`, and the row kept "so it runs the version it had" over a back end that did not.
       */
      if (!(found.readiness === "starting" && unfinished !== null)) {
        failedTo = null;
      }
      if (isReady(found)) {
        if (!found.stack) {
          update({ blocked: { said: said("missing-stack"), reason: null } });
          return null;
        }
        return {
          apiUrl: found.stack.urls.api,
          gatewayWsUrl: found.stack.urls.gateway,
          ...(kept ? { notice: onInstalledReleaseSaid(kept) } : {}),
        };
      }
      const row = localReadiness({
        runtime: "unknown",
        intelligence: found,
        openBot: "unknown",
        provider: "unvalidated",
      }).intelligence;
      // Not with an update on record: the CLI refuses `start` then (see above).
      if (
        row.action === "start-intelligence" &&
        !startedIntelligence &&
        unfinished === null
      ) {
        startedIntelligence = true;
        const started = await report("start");
        if (!started) return null;
        if (started.outcome !== "completed") return stuck(started);
        continue;
      }
      const waking =
        woken && found.readiness === "degraded" && unfinished !== null;
      const comingUp =
        servicesComingUp(found) || (wasSlow && degradedWhileStarting(found));
      if (
        !waking &&
        !comingUp &&
        (found.readiness !== "starting" || row.state === "blocked")
      ) {
        return stuck(found);
      }
      // Still not working when the time is up: said as it is, and the log says how long it waited.
      if (comingUp && tries >= pollDelays.length) return stuck(found);
      if (tries >= pollDelays.length) {
        const timedOut =
          "OpenBot didn't get ready in time. Retry to check again.";
        // The log says how long it waited and what the back end last said (`back_end_wait_ended`).
        backEndWaitEnded(timedOut);
        update({ blocked: { said: timedOut, reason: null } });
        return null;
      }
      if (!(await pause(pollDelays[tries], token))) return null;
    }
  }

  async function run(from: Phase): Promise<void> {
    halt();
    const token = generation.current;
    update({
      blocked: null,
      problem: null,
      detail: null,
      download: null,
      updateFailed: null,
      updateBroke: false,
      held: null,
      again: 0,
    });
    const { root } = latest.current;
    let id = latest.current.stack;
    const stop = (reason?: {
      said: string;
      reason?: LocalReason | null;
      shortfall?: Shortfall;
    }) => {
      if (generation.current !== token) return;
      update({
        running: false,
        ...(reason
          ? {
              blocked: {
                said: reason.said,
                reason: reason.reason ?? null,
                ...(reason.shortfall ? { shortfall: reason.shortfall } : {}),
              },
            }
          : {}),
      });
    };
    /*
     * The engine first. Every CLI call below needs it, and a relaunch after a restart finds Docker
     * Desktop quit or OpenBot's Podman machine stopped. Without this the CLI answered
     * "docker-unavailable" and the sequence stopped at "Waiting for the back end", before Start,
     * which is where the engine used to be woken. The screen says Docker's hand-off meanwhile (see
     * `handOffNow`), and OpenBot comes back to the front once Docker answers. Start wakes the
     * engine again itself, so a run that only starts OpenBot skips this.
     */
    const began = Date.now();
    // A new run counts from here; Start OpenBot after a run that got ready carries on its journey.
    if (from !== "start" || now.current.began === null)
      update({
        began: from,
        runSince: began,
        trail: [],
        trailKind: null,
        trailSince: null,
        updating: false,
        services: null,
      });
    if (from !== "start") {
      update({ at: from, running: true, since: began });
      try {
        await wakeEngine(root);
      } catch (error) {
        if (generation.current !== token) return;
        update({ problem: asProblem(error) });
        return stop();
      }
      if (generation.current !== token) return;
    }
    for (const [phase] of PHASES.slice(PHASES.findIndex(([p]) => p === from))) {
      if (generation.current !== token) return;
      // Ready, and waiting for the go-ahead.
      if (phase === "start" && !go.current) return stop();
      // The first row keeps the time the engine took, so its elapsed time does not start over.
      update({
        at: phase,
        running: true,
        since: phase === from ? began : Date.now(),
      });
      if (phase === "setup") {
        const carried = accepted.current;
        let report: LocalReport | null = null;
        for (;;) {
          const started = setUpLocalEval(root, carried);
          const unfollowTrail = followSteps(started.attempt, token, "setup");
          // A setup that resumes a stack downloads the images it still needs first.
          const unfollow = followDownload(started.attempt, token);
          report = await call(
            { attempt: started.attempt, answer: started.report },
            token,
          ).finally(() => {
            unfollow();
            unfollowTrail();
          });
          if (!report) return stop();
          // Not started for a drive that is short: paused, not stopped, until there is room.
          const short = heldForRoom(report);
          if (!short) break;
          update({ held: engineTooSmallSaid(short), download: null });
          const room = await waitForRoom(token);
          if (generation.current === token) update({ held: null });
          if (!room) return stop();
        }
        if (!report) return stop();
        update({
          refused:
            report.reason === "eula-acceptance-required" ? carried : null,
        });
        if (report.outcome !== "completed") {
          return stop({
            said: said(report),
            reason: report.reason,
            shortfall:
              report.reason === "resources-short"
                ? report.shortfall
                : undefined,
          });
        }
        if (!report.stack) return stop({ said: said("missing-stack") });
        accepted.current = null;
        id = report.stack.id;
        latest.current.onRecorded(id, false);
      }
      if (phase === "connect") {
        const started = connectLocalEval(root);
        const answered = await call(
          { attempt: started.attempt, answer: started.connection },
          token,
        );
        if (!answered) return stop();
        if (answered.outcome !== "completed" || answered.conflicted) {
          return stop({
            said: connectionSaid(answered),
            reason: answered.reason,
          });
        }
        id = answered.stack?.id ?? id;
        if (!id) return stop({ said: said("missing-stack") });
        latest.current.onRecorded(id, true);
      }
      if (phase === "wait") {
        if (!id) return stop({ said: said("missing-stack") });
        const found = await waitForReady(id, token);
        if (!found) return stop();
        startable.current = found;
      }
      if (phase === "start") {
        const target = startable.current;
        if (!target) return run("wait");
        const outcome = await latest.current.onStart(target);
        if (outcome === "failed") {
          return stop({ said: START_FAILED_SAID });
        }
        go.current = false;
        // Waiting on something else, which gives the go-ahead again when it is done.
        if (outcome === "deferred") return stop();
        // The window is becoming OpenBot: nothing here changes before OpenBot's page replaces it.
        if (outcome === "opening") return;
      }
    }
    stop();
  }

  const first = (): Phase =>
    latest.current.stack && latest.current.connected ? "wait" : "setup";
  const stopped =
    !state.running &&
    state.at !== null &&
    (state.blocked !== null || state.problem !== null);
  const ready = !state.running && state.at === "wait" && !stopped;

  function prepare() {
    if (now.current.running) return;
    void run(first());
  }

  function start() {
    go.current = true;
    const { at, running, blocked, problem } = now.current;
    // A running sequence starts OpenBot when it gets there; a stopped one waits for Retry.
    if (running || blocked || problem) return;
    const from: Phase = at === "wait" ? "start" : first();
    // Deferred a tick: the screen that gave the go-ahead has rendered what it chose by then, and a
    // development double mount runs the CLI once.
    update({ running: true });
    queued.current = setTimeout(() => {
      queued.current = null;
      void run(from);
    }, 0);
  }

  /** A press that runs the stopped step again: Retry, and what a sign-in or Accept carries on to. */
  function retry() {
    const { at } = now.current;
    if (!at) return;
    const stop = stopKey(now.current);
    pressedFrom.current =
      stop === null ? null : { stop, again: now.current.again };
    void run(at);
  }

  function tryAgain() {
    lookNow.current?.();
  }

  /*
   * The backend OpenBot set up is gone with everything in it (`stack-lost`): set up from the start.
   * OpenBot's own software is installed again first (`installAgain`). On box I the backend went
   * with OpenBot's machine, the machine made again had none of it, and Start was refused after
   * setup, so the window went back from Starting to Installing. Setup then forgets the old stack
   * itself when its cluster is gone (`lost_stack` in local_eval.rs) and sets up a new one, and
   * connect, wait and start follow as on a first setup: one journey forward. The sign-in and the AI
   * connection are kept: neither was in what went.
   *
   * The same for a backend whose cluster alone is gone (`backend-gone`), as after
   * `docker container prune` removed its stopped node: setup makes the cluster again for the same
   * stack, with its saved licence and keys, so OpenBot's own data and its link to the backend stay.
   * OpenBot's own installation is left as it is there, never installed again: a Mac whose folder
   * was still on 1.0.3 under Desktop 1.1.2 failed a first install that asked for a Bot 1.0.3 did
   * not have, while Start takes the update path, moving the folder to this app's release first.
   */
  async function startFresh() {
    if (now.current.running) return;
    // Only the backend went: OpenBot's own installation is as it was, and is not installed again.
    const backendOnly = now.current.blocked?.reason === "backend-gone";
    halt();
    const token = generation.current;
    go.current = true;
    latest.current.onForgotten();
    // Nothing of the lost backend's rows is left to show: the install's rows come first.
    update(idle);
    if (!backendOnly && !(await latest.current.installAgain())) return;
    // Stopped or left while it installed.
    if (generation.current !== token) return;
    void run("setup");
  }

  function acceptTerms(version: string) {
    accepted.current = version;
    retry();
  }

  function cancel() {
    halt();
    // Before its first row, nothing ran: there is nothing to retry.
    update(
      now.current.at === null
        ? { running: false }
        : {
            running: false,
            blocked: { said: said("cancelled"), reason: null },
          },
    );
  }

  function reset() {
    halt();
    go.current = false;
    startable.current = null;
    update(idle);
  }

  const reached = state.at
    ? PHASES.findIndex(([phase]) => phase === state.at)
    : -1;
  const steps: Progress[] = PHASES.slice(0, reached + 1).flatMap(
    ([phase, label], index): Progress[] => {
      const row: Progress =
        index < reached
          ? { step: label, ok: true, detail: "" }
          : state.running && state.held
            ? {
                step: label,
                ok: true,
                running: true,
                paused: true,
                detail: state.held,
                onTryAgain: tryAgain,
                position: { at: index + 1, of: PHASES.length },
              }
            : state.running
              ? {
                  step: label,
                  ok: true,
                  running: true,
                  // What is happening now and how long is left is the journey's (`StartJourney`): the
                  // row says only what is particular to it, such as an update's download.
                  detail: state.detail ?? "",
                  downloads: state.download ?? undefined,
                  startedAt: state.since ?? undefined,
                  position: { at: index + 1, of: PHASES.length },
                }
              : stopped
                ? { step: label, ok: false, detail: state.blocked?.said ?? "" }
                : { step: label, ok: true, detail: "" };
      if (phase !== "wait" || !state.updateFailed) return [row];
      // Failed only when it left the services not working, which stops the Start. Otherwise a
      // note: the services run the version they had, or the next Start finishes the update.
      return [
        row,
        state.updateBroke
          ? { step: UPDATING, ok: false, detail: state.updateFailed }
          : {
              step: UPDATING,
              ok: true,
              note: updateNote(state.updateFailed),
              detail: state.updateFailed,
            },
      ];
    },
  );

  return {
    ...state,
    ready,
    stopped,
    steps,
    prepare,
    start,
    retry,
    tryAgain,
    acceptTerms,
    cancel,
    reset,
    startFresh,
  };
}

/**
 * The local sequence's rows and its one control at a time: Cancel while a CLI call runs, Retry
 * once it stopped, and Start OpenBot when nothing has run yet and `offerStart` is set.
 */
export function LocalIntelligence({
  sequence,
  offerStart = false,
  handOff = null,
  open = [],
  releaseDue = false,
  interrupted = null,
  waitingOn = null,
  room = null,
  presentation = "default",
}: {
  sequence: LocalSequence;
  presentation?: "default" | "rail";
  offerStart?: boolean;
  /**
   * An update this computer has no room for (`local_eval::update_room`), said with its figures
   * under the screen's heading, with Retry beside it. The row that stopped says why in a few
   * words, the rows hold no Retry of their own, and the logs are offered once, here.
   */
  room?: { reason: string; logs: Problem } | null;
  /**
   * What the person has to choose before the sequence can go on, when it stopped for that: its
   * row waits on them, with no Failed and no Retry (leftover data, `StartFresh`).
   */
  waitingOn?: string | null;
  /** Start updates OpenBot itself (`upgrade_due`): the journey counts it from the start. */
  releaseDue?: boolean;
  /** This Start finishes an update that was interrupted, and what is known of the data so far. */
  interrupted?: { dataKept: DataKept | null } | null;
  /** What Docker Desktop's window may want while the engine wakes: see `handOffNow`. */
  handOff?: string | null;
  /** What OpenBot's own start reports (`setup:progress`): the journey's last stretch. */
  open?: readonly Progress[];
}) {
  const { at, running, stopped, problem } = sequence;
  const tooSmall = stopped ? sequence.blocked?.shortfall : undefined;
  const plan = usePodmanPlan(tooSmall);
  // The journey owns the current operation. Only finished work belongs in its quiet milestones;
  // update notes and recovery directions stay visible separately, without claiming completion.
  const journeying = offerStart && running && !stopped && !sequence.held;
  const releasing = open.some((row) => row.step === "release" && row.running);
  const releaseDetail = at === "start" && releasing;
  const detail = releaseDetail ? RELEASE_SAID : sequence.detail;
  const completed = (row: Progress) =>
    row.ok &&
    !row.running &&
    !row.waiting &&
    !row.paused &&
    !row.pending &&
    !row.note;
  const notices = journeying
    ? sequence.steps.filter((row) => !completed(row) && !row.running)
    : [];
  const rows = journeying
    ? sequence.steps.filter(completed)
    : waitingOn && stopped
      ? sequence.steps.map((row) =>
          row.ok ? row : { ...row, ok: true, waiting: true, detail: waitingOn },
        )
      : room && stopped
        ? sequence.steps.map((row) =>
            row.ok ? row : { ...row, detail: room.reason },
          )
        : plan && tooSmall
          ? // What happened on the row; what to do in the card under it.
            sequence.steps.map((row) =>
              row.ok
                ? row
                : { ...row, detail: podmanTooSmallSaid(tooSmall, plan) },
            )
          : sequence.steps;
  /*
   * A stop with a problem is what the screen is about now, so what went wrong and Retry come first,
   * where the current step was, and the rows that led to it follow as a quiet history. On a Mac
   * with a 1024x768 screen the rows came first: the window showed "Failed · OpenBot did not
   * start." while the reason and Retry sat below the fold, and nothing said the window scrolled.
   * A stop that asks the person for something (signing in, the agreement, setting up again) or a
   * Podman machine too small keeps its own card and action instead.
   */
  const failedFirst =
    offerStart &&
    stopped &&
    Boolean(problem) &&
    !waitingOn &&
    !room &&
    !(plan && tooSmall) &&
    !needsPerson(sequence);
  /*
   * Under a failure shown first, the card says why: the row that stopped says only that it failed.
   * Its own sentence ("OpenBot did not start.") sat under the card as a second, vaguer reason. In
   * the sidebar's presentation the page shows no rows at all then: the sidebar names every stage,
   * the failed one included, and the card is the page.
   */
  const pageRows = failedFirst
    ? presentation === "rail"
      ? []
      : rows.map((row) => (row.ok ? row : { ...row, detail: "" }))
    : presentation === "rail"
      ? rows.filter((row) => !completed(row))
      : rows;

  return (
    <section
      aria-label="OpenBot on this computer"
      className={
        presentation === "rail" && journeying ? "update-progress" : undefined
      }
    >
      {failedFirst && problem && (
        <Failure
          problem={problem}
          onRetry={sequence.retry}
          retryLabel="Retry"
        />
      )}
      {journeying && (
        <StartJourney
          sequence={sequence}
          open={open}
          now={handOff}
          releaseDue={releaseDue}
          description={
            presentation !== "rail"
              ? undefined
              : releaseDue || releasing
                ? interrupted
                  ? INTERRUPTED_SAID
                  : "OpenBot opens by itself when it's ready."
                : // A start, with the Starting screen's words: the wait has a reason, said plainly.
                  "Everything OpenBot needs runs on your computer. OpenBot opens by itself when it's ready."
          }
        />
      )}
      {journeying && !releaseDetail && detail && <p>{detail}</p>}
      {notices.length > 0 && (
        <SetupProgress steps={notices} presentation="focus" />
      )}
      {!(presentation === "rail" && journeying) && (
        <SetupProgress
          // The rail holds every stage; the page keeps only the one that stopped, with its words.
          steps={pageRows}
          showElapsed={!journeying}
          presentation={
            offerStart
              ? journeying || failedFirst
                ? "milestones"
                : "focus"
              : "list"
          }
        />
      )}
      {/* The release reassurance arrives after Start begins. Keep it below completed work so
          those milestones stay anchored when the update starts or its download changes. */}
      {journeying && releaseDetail && presentation !== "rail" && (
        <p>{detail}</p>
      )}
      {journeying && presentation === "rail" && (releaseDue || releasing) && (
        <p className="update-data-reassurance">
          {/* Over an interrupted update, only once the shell has checked. Its line is kept. */}
          {interrupted
            ? interrupted.dataKept && DATA_KEPT_SAID[interrupted.dataKept]
            : "Your Bots, sign-ins and data stay as they are."}
        </p>
      )}
      {handOff && !journeying && <StatusLine>{handOff}</StatusLine>}
      <LocalNeeds sequence={sequence} />
      <SameAsBefore sequence={sequence} />
      {stopped && problem && !waitingOn && !room && !failedFirst && (
        <Failure problem={problem} />
      )}
      {plan && tooSmall && !waitingOn && (
        <PodmanTooSmall
          key={plan.machine}
          plan={plan}
          shortfall={tooSmall}
          onRetry={sequence.retry}
        />
      )}
      {/* Nothing else to offer under a too-small Podman machine, or under a failure shown first:
          their cards hold Retry. */}
      {!(plan && tooSmall) && !(room && stopped) && !failedFirst && (
        <div className="row">
          {running && at !== "start" && (
            <button type="button" className="quiet" onClick={sequence.cancel}>
              Cancel
            </button>
          )}
          {/* Cancel stops the setup's own calls. The last step is OpenBot starting, or updating and
            starting, which can't be stopped partway. Said where Cancel was, in its height: on
            Windows G Cancel went at step 4 and the card shrank under the rows. */}
          {running && at === "start" && (
            <p className="cannot-cancel">
              {releasing || releaseDue
                ? "You can't cancel this last step. Stopping it partway could leave the update half done."
                : "You can't cancel this last step. Stopping it partway could leave OpenBot half started."}
            </p>
          )}
          {/* A Podman machine too small has its Retry in its card (`PodmanTooSmall`). */}
          {/* An ended licence that needs the person has one action, in its card: Accept and renew,
              or Sign in. A Retry beside it would only ask again without them. */}
          {stopped &&
            !waitingOn &&
            !room &&
            !backendLost(sequence) &&
            !(needsPerson(sequence) && sequence.blocked?.renewal) &&
            !plan && (
              <button type="button" onClick={sequence.retry}>
                Retry
              </button>
            )}
          {offerStart && !running && at === null && (
            <button type="button" onClick={sequence.start}>
              Start OpenBot
            </button>
          )}
        </div>
      )}
      {/* A stop said on its row ("Retry. If it stops again, copy the logs below.") has its logs
          here, under Retry, as the status card on the other screens has (`LocalStatus`). A failure
          with a problem has them in its own card (`Failure`), a stop the person clears (signing
          in, the agreement, Start fresh) has its own action instead, and their own Cancel is no
          failure to troubleshoot. */}
      {stopped && room && <TroubleshootingLogs problem={room.logs} />}
      {stopped &&
        !room &&
        !problem &&
        !waitingOn &&
        !needsPerson(sequence) &&
        sequence.blocked &&
        sequence.blocked.said !== said("cancelled") && (
          <TroubleshootingLogs problem={{ said: sequence.blocked.said }} />
        )}
    </section>
  );
}

/**
 * Intelligence on a screen that is about something else: nothing while it works, and a card that
 * cannot be missed when it stops. The person is installing OpenBot or choosing an AI here; a second
 * progress line competed with that, and its full progress has its own step later. A stop is shown
 * at once, because finding out only at that later step would waste the minutes since: one they
 * clear themselves (signing in, accepting the agreement) with its action, anything else with Retry.
 */
export function LocalStatus({
  sequence,
  download = true,
}: {
  sequence: LocalSequence;
  /** Its download's row too. Off where the background install's row says it already. */
  download?: boolean;
}) {
  const tooSmall = sequence.stopped ? sequence.blocked?.shortfall : undefined;
  const plan = usePodmanPlan(tooSmall);
  if (!sequence.stopped) {
    // The rest of OpenBot downloads behind the screen in front: say how far, so the wait is visible.
    if (!download || !sequence.running || !sequence.download) return null;
    return (
      <SetupProgress
        label="OpenBot download"
        showElapsed={false}
        steps={[
          {
            step: "Downloading the rest of OpenBot",
            ok: true,
            running: true,
            // The row says the time left from the download's own speed.
            detail: "",
            downloads: sequence.download,
            // The install's third part, alongside the second on the Install step.
            position: { at: 3, of: 4 },
          },
        ]}
      />
    );
  }
  const needs = needsPerson(sequence);
  // Stopped at Start: Intelligence got as far as ready and licensed, and OpenBot is what failed.
  const openBot = !needs && sequence.at === "start";
  return (
    <section
      className={`local-alert${needs ? " needs" : ""}`}
      role="alert"
      aria-label={openBot ? "OpenBot" : "Setup"}
    >
      <h2>
        {needs
          ? "Setup needs you"
          : openBot
            ? "OpenBot did not start"
            : "Setup stopped"}
      </h2>
      <SameAsBefore sequence={sequence} />
      {needs ? (
        <LocalNeeds sequence={sequence} explain />
      ) : (
        <>
          <p>
            {openBot
              ? "Everything else is ready. Retry starts OpenBot again."
              : plan && tooSmall
                ? podmanTooSmallSaid(tooSmall, plan)
                : (sequence.blocked?.said ?? sequence.problem?.said)}
          </p>
          {plan && tooSmall && (
            <PodmanTooSmall
              key={plan.machine}
              plan={plan}
              shortfall={tooSmall}
              onRetry={sequence.retry}
            />
          )}
          {!plan && (
            <div className="row">
              <button type="button" onClick={sequence.retry}>
                Retry
              </button>
            </div>
          )}
          <TroubleshootingLogs
            problem={
              sequence.problem ??
              (sequence.blocked ? { said: sequence.blocked.said } : null)
            }
          />
        </>
      )}
    </section>
  );
}

/**
 * What the person does when local setup stops for them, in the window where it stopped: sign in,
 * or read and accept the evaluation agreement. Setup then carries on by itself.
 *
 * The agreement is the person's to accept. They read it at its own address and click Accept here;
 * that click is passed to the CLI as the version they accepted (a product decision of 2026-10-22).
 * Nothing accepts it without the click.
 */
export function LocalNeeds({
  sequence,
  explain = false,
}: {
  sequence: LocalSequence;
  /** Says what stopped as well, where no row of the sequence says it (`LocalStatus`). */
  explain?: boolean;
}) {
  if (!needsPerson(sequence)) return null;
  const reason = sequence.blocked?.reason;
  const renewal = sequence.blocked?.renewal === true;
  if (reason === "authentication-required")
    return (
      <SignInToCopilotKit
        onSignedIn={sequence.retry}
        renewal={renewal}
        now={sequence.blocked?.signInNow === true}
      />
    );
  if (reason === "stack-lost" || reason === "backend-gone")
    return (
      <StartFresh
        said={explain ? (sequence.blocked?.said ?? null) : null}
        label={reason === "backend-gone" ? "Set up again" : "Start fresh"}
        onStartFresh={sequence.startFresh}
      />
    );
  if (reason === "eula-acceptance-required")
    return (
      <AcceptTerms
        refused={sequence.refused}
        onAccept={sequence.acceptTerms}
        onRetry={sequence.retry}
        renewal={renewal}
      />
    );
  if (reason === "other-organization" || reason === "licence-unverified")
    return (
      <LicenceElsewhere
        licenceOrganization={sequence.blocked?.licenceOrganization}
        signedInOrganization={sequence.blocked?.signedInOrganization}
        said={explain ? (sequence.blocked?.said ?? null) : null}
        again={sequence.again}
        onSignedIn={sequence.retry}
      />
    );
  return null;
}

/** What a press that changed nothing says, beside the stop it ended in again: `times` in a row. */
export function sameAsBeforeSaid(times: number): string {
  return times > 1
    ? `That didn't change anything, ${times} times in a row. Copy the logs and get setup help.`
    : "That didn't change anything. If it keeps happening, get setup help.";
}

/**
 * The person's last press ended in the same stop it began from (`again`): said, with the next step,
 * so the screen never looks as if the press did nothing. A licence of another organization says its
 * own next step in its card (`LicenceElsewhere`).
 */
function SameAsBefore({ sequence }: { sequence: LocalSequence }) {
  if (!sequence.stopped || sequence.again === 0) return null;
  if (otherOrganization(sequence)) return null;
  return (
    <div className="local-needs" role="status">
      <p>{sameAsBeforeSaid(sequence.again)}</p>
      <SetupHelp />
    </div>
  );
}

/** The licence is another organization's than the sign-in's, both by name. */
function otherOrganization(sequence: LocalSequence): boolean {
  const blocked = sequence.blocked;
  return (
    (blocked?.reason === "other-organization" ||
      blocked?.reason === "licence-unverified") &&
    Boolean(blocked.licenceOrganization) &&
    Boolean(blocked.signedInOrganization) &&
    blocked.licenceOrganization !== blocked.signedInOrganization
  );
}

function needsPerson(sequence: LocalSequence): boolean {
  const reason = sequence.stopped ? sequence.blocked?.reason : null;
  return (
    reason === "authentication-required" ||
    reason === "eula-acceptance-required" ||
    reason === "stack-lost" ||
    reason === "backend-gone" ||
    reason === "other-organization" ||
    reason === "licence-unverified"
  );
}

/**
 * An ended licence that renewing can't reach from this sign-in, with the one step the person can
 * take. The licence service renews a licence only for the organization it was issued to, and the
 * CopilotKit sign-in is one for every app on the computer, so a sign-in in a terminal to another
 * organization moves OpenBot's too (a Mac on 1.2.23: four days of Retry that could never work).
 *
 * The licence names another organization than the sign-in: switch to that one, then sign in to
 * it, and renewing runs again, as JetBrains' IDEs ask for the account that holds the licence and
 * Claude Code has you choose the organization in the browser. Anything else (the same organization,
 * or a name not known) has no step here that could change the answer: get setup help, with the
 * logs. No Retry.
 *
 * Two steps, because the sign-in alone could not move it. The CLI keeps a sign-in that still works
 * (`already_authenticated`), so Sign in signs it out first (`switchAccount`). And the approval page
 * signs in to the organization the browser has open, with no way to name another, so the person
 * switches the browser to the licence's organization first (`ORGANIZATION_SWITCH_URL`). A sign-in
 * that still lands in the other organization says so, with the same steps (`again`).
 *
 * The names come from the licence and the sign-in, never ids or emails, and are shown as text.
 */
export function LicenceElsewhere({
  licenceOrganization,
  signedInOrganization,
  said,
  again = 0,
  onSignedIn,
}: {
  licenceOrganization?: string;
  signedInOrganization?: string;
  /** What stopped, where no row says it (`LocalStatus`). */
  said: string | null;
  /** How many sign-ins in a row still landed in the other organization. */
  again?: number;
  onSignedIn: () => void;
}) {
  if (
    licenceOrganization &&
    signedInOrganization &&
    licenceOrganization !== signedInOrganization
  )
    return (
      <SignInToCopilotKit
        onSignedIn={onSignedIn}
        renewal
        switchAccount
        message={
          again > 0
            ? `You're still signed in to ${signedInOrganization}${again > 1 ? `, after ${again} sign-ins` : ""}. The sign-in goes to the organization your browser has open, so switch it to ${licenceOrganization} first:`
            : `This OpenBot's license belongs to ${licenceOrganization}, and you're signed in to ${signedInOrganization}. To renew it:`
        }
        role={again > 0 ? "status" : undefined}
        steps={
          <ol className="licence-steps">
            <li>
              Switch your browser to {licenceOrganization}.{" "}
              <ExternalLink href={ORGANIZATION_SWITCH_URL}>
                Switch organization
              </ExternalLink>
            </li>
            <li>
              Sign in to {licenceOrganization}, and approve the sign-in in{" "}
              {licenceOrganization}.
            </li>
          </ol>
        }
        confirmSwitch={`This signs OpenBot on this computer out of ${signedInOrganization}, then opens the sign-in for ${licenceOrganization}.`}
        label={`Sign in to ${licenceOrganization}`}
      />
    );
  return (
    <div className="local-needs">
      {/* The row above says what happened and that Retry won't help: getting help is the step. */}
      {said && <p>{said}</p>}
      <SetupHelp />
      <TroubleshootingLogs
        problem={{
          said:
            said ??
            "Your OpenBot license has ended, and OpenBot couldn't renew it.",
        }}
      />
    </div>
  );
}

/**
 * Where a person switches the organization their browser signs in to, which the approval page binds
 * a sign-in to: the CopilotKit dashboard's organization chooser, at the address the pinned CLI's
 * sign-in uses.
 */
export const ORGANIZATION_SWITCH_URL =
  "https://dashboard.operations.copilotkit.ai/org";

/** The backend is gone: Retry would only ask again about it, so setting up again is the one way on. */
function backendLost(sequence: LocalSequence): boolean {
  const reason = sequence.blocked?.reason;
  return (
    sequence.stopped && (reason === "stack-lost" || reason === "backend-gone")
  );
}

/** The one way on once the backend is gone: set OpenBot up again. What is gone is said with it. */
function StartFresh({
  said,
  label,
  onStartFresh,
}: {
  said: string | null;
  label: string;
  onStartFresh: () => void;
}) {
  return (
    <div className="local-needs">
      {said && <p>{said}</p>}
      <div className="row">
        <button type="button" onClick={onStartFresh}>
          {label}
        </button>
      </div>
    </div>
  );
}

export function SignInToCopilotKit({
  onSignedIn,
  renewal = false,
  now = false,
  message,
  steps,
  role,
  switchAccount = false,
  confirmSwitch,
  label = "Sign in to OpenBot",
}: {
  onSignedIn: () => void;
  /** Signing in renews the licence that ended, rather than finishing setup. */
  renewal?: boolean;
  /** Starts the sign-in on arrival: the person's last press already asked for what it leads to. */
  now?: boolean;
  /** What the card says, where it says more than why to sign in (`LicenceElsewhere`). */
  message?: string;
  /** What to do, in order, under the message (`LicenceElsewhere`). */
  steps?: ReactNode;
  /** `status` where the message says a press ended where it began. */
  role?: "status";
  /** The CLI signs out first, to sign in to another organization (`signInToCopilotKit`). */
  switchAccount?: boolean;
  /** With `switchAccount`: what signing out does, asked before it runs, with Cancel. */
  confirmSwitch?: string;
  /** The button, where the sign-in is to one organization in particular. */
  label?: string;
}) {
  /** The sign-in being waited on, if one is. */
  const [waiting, setWaiting] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** The person pressed the sign-in, and is asked first whether to sign out (`confirmSwitch`). */
  const [confirming, setConfirming] = useState(false);
  const attempt = useRef<string | null>(null);
  // Leaving stops the wait for the browser.
  useEffect(
    () => () => {
      if (attempt.current) cancelLocalEval(attempt.current).catch(() => {});
    },
    [],
  );

  async function signIn() {
    setFailed(null);
    const started = signInToCopilotKit({ switchAccount });
    attempt.current = started.attempt;
    setWaiting(started.attempt);
    try {
      const signedIn = await started.signedIn;
      if (attempt.current !== started.attempt) return;
      // Asked to switch, and the CLI kept the sign-in it had: renewing again would only be
      // refused again, so say it and offer the sign-in again.
      if (signedIn && switchAccount && (await started.alreadySignedIn))
        setFailed(SIGN_OUT_DID_NOT_TAKE);
      else if (signedIn) onSignedIn();
      else setFailed("Sign-in did not finish. Try again.");
    } catch (error) {
      if (attempt.current !== started.attempt) return;
      setFailed(
        error instanceof LocalEvalError && error.category !== "unrecognized"
          ? said(error.category)
          : "Sign-in did not finish. Try again.",
      );
    } finally {
      if (attempt.current === started.attempt) {
        attempt.current = null;
        setWaiting(null);
      }
    }
  }

  // Once, on arrival, when the person's last press already asked for this: Accept and renew with
  // the sign-in ended goes straight on to it, as a signed-in app re-authenticates and carries on.
  const startedOnArrival = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arrival.
  useEffect(() => {
    if (now && !startedOnArrival.current) {
      startedOnArrival.current = true;
      void signIn();
    }
  }, []);

  /** Stop the CLI's sign-in and offer it again. */
  function cancel() {
    const running = attempt.current;
    attempt.current = null;
    if (running) cancelLocalEval(running).catch(() => {});
    setWaiting(null);
  }

  return (
    <div className="local-needs">
      <Lockup byCopilotKit size={22} />
      <p role={role}>
        {message ??
          (renewal
            ? "Sign in to renew OpenBot's license."
            : "Sign in to finish setting up OpenBot.")}
      </p>
      {steps}
      {waiting ? (
        <CopilotKitSignInWait
          attempt={waiting}
          waiting="Finish signing in to OpenBot in your browser…"
          onCancel={cancel}
        />
      ) : confirming && confirmSwitch ? (
        // Signing out is the person's to choose: said before anything signs out, with Cancel.
        <div className="local-confirm">
          <p>{confirmSwitch}</p>
          <div className="row">
            <button
              type="button"
              className="quiet"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                void signIn();
              }}
            >
              Sign out and continue
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button
            type="button"
            onClick={() => {
              if (confirmSwitch) {
                setFailed(null);
                setConfirming(true);
              } else void signIn();
            }}
          >
            {label}
          </button>
        </div>
      )}
      {failed && (
        <p className="footnote" role="alert">
          {failed}
        </p>
      )}
    </div>
  );
}

/** A switch whose sign-out didn't take: the CLI answered with the sign-in it already had. */
const SIGN_OUT_DID_NOT_TAKE =
  "OpenBot couldn't sign out of the organization you're signed in to. Try again.";

export function AcceptTerms({
  refused,
  onAccept,
  onRetry,
  renewal = false,
}: {
  /** The version setup was already given and did not take. */
  refused: string | null;
  onAccept: (version: string) => void;
  onRetry: () => void;
  /** Accepting renews the licence that ended: CopilotKit asks for the agreement each renewal. */
  renewal?: boolean;
}) {
  const [terms, setTerms] = useState<LocalTerms | null>(null);
  const [failed, setFailed] = useState(false);
  /** How many times the agreement was asked again while the engine was not answering. */
  const [askedAgain, setAskedAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again on each wait's end.
  useEffect(() => {
    let current = true;
    let again: ReturnType<typeof setTimeout> | null = null;
    // A renewal is for a backend already installed: the CLI is asked, never first setup's check
    // of the engine's room, which read an installed Mac's disk as too small (`window_terms`).
    const started = localEvalTerms(renewal);
    started.terms.then(
      (read) => {
        if (!current) return;
        // An engine that is not answering yet is waited for, as the Account step waits, never
        // said as an agreement that could not be shown.
        if (read.status === "engine-not-ready") {
          again = setTimeout(
            () => current && setAskedAgain((asked) => asked + 1),
            engineWaitMs(askedAgain),
          );
          return;
        }
        setTerms(read);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
      if (again) clearTimeout(again);
      cancelLocalEval(started.attempt).catch(() => {});
    };
  }, [askedAgain]);

  // The CopilotKit sign-in ended between the renewal and the agreement: sign in, then renew.
  if (renewal && terms?.status === "signed-out")
    return <SignInToCopilotKit onSignedIn={onRetry} renewal />;
  if (failed || (terms && terms.status !== "required"))
    return (
      <div className="local-needs">
        <p className="footnote">
          The license agreement could not be shown. Try again.
        </p>
        <div className="row">
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    );
  if (terms?.status !== "required")
    return <StatusLine>Getting the license agreement…</StatusLine>;
  if (terms.version === refused)
    return (
      <div className="local-needs">
        <p className="footnote">
          OpenBot couldn't record your acceptance. If a coding agent or a script
          opened OpenBot, quit it, open it yourself, and accept again.
        </p>
        <div className="row">
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    );
  return (
    <div className="local-needs">
      {/* The organization and the agreement's version are the log's, as on the Account step. */}
      <p>
        {renewal
          ? "To renew OpenBot's license, accept the OpenBot by CopilotKit license agreement."
          : "To run OpenBot on this computer, accept the OpenBot by CopilotKit license agreement."}
      </p>
      <p className="footnote">
        <ExternalLink href={terms.url}>Read the license agreement</ExternalLink>
      </p>
      <div className="row">
        <button type="button" onClick={() => onAccept(terms.version)}>
          {renewal ? "Accept and renew" : "Accept"}
        </button>
      </div>
    </div>
  );
}
