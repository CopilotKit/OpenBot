import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { EarlierVersion } from "./EarlierVersion";
import {
  AcceptTerms,
  LicenceElsewhere,
  type RenewalAsks,
  SignInToCopilotKit,
} from "./LocalIntelligence";
import { MoveConfirm, type ToConfirm } from "./MoveConfirm";
import { type LeftOut, leftOutSaid } from "./moveLeftOut";
import {
  advance,
  freshStages,
  type MoveProgress,
  type Stages,
  stageRows,
  stopped,
} from "./MoveToCloud";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import type { ModelChoice } from "./ProviderPicker";
import { SetupPage } from "./SetupPage";
import { type Progress, SetupProgress, StatusLine } from "./SetupProgress";

/**
 * The move from the OpenBot installed before (Docker or Podman, up to 1.2.25) into this one, which
 * the first launch that finds it runs by itself (`desktop_scv1_move`).
 *
 * 1. `scv1_move_pending` at launch: the earlier OpenBot's folder, or null.
 * 2. `scv1_move_carry` once this OpenBot is prepared: its licence, AI keys and sign-ins carried
 *    over, so the account and AI steps pass by themselves, and the AI connection to start on.
 * 3. Start, as ever, on that connection.
 * 4. `scv1_move_run` with this OpenBot running: the earlier one started, everything moved, checked,
 *    and only then removed. A move that isn't verified removes nothing and offers Retry alone:
 *    this OpenBot never runs beside the earlier one.
 */
export type Scv1Pending = {
  root: string;
  /** The move began at an earlier launch (its journal has steps done): the relaunch resumes it. */
  resumes?: boolean;
  /** Putting the earlier OpenBot back at this launch, as `scv1_move_status` says it. */
  putBack?: Scv1PutBack | null;
  /**
   * A put-back was due at this launch. The move waits for Retry on this alone: a put-back can end
   * before the first check reads its status, and leave none.
   */
  putBackDue?: boolean;
  /**
   * Parts of this OpenBot that a run before this one left running couldn't be stopped, or told for
   * certain to be its own: the shell's sentence. Nothing of the earlier OpenBot is started or
   * removed, and this OpenBot doesn't start, until a Retry finds them gone (`Scv1Blocked`).
   */
  blocked?: string | null;
};

/**
 * Putting the earlier OpenBot back after a move that failed or was cut short. `said` is the shell's
 * own sentence: for `failed`, how to start the earlier OpenBot.
 */
export type Scv1PutBack = {
  state: "restoring" | "restored" | "failed";
  said: string;
};

/**
 * What `scv1_move_status` says of the move: the put-back, and the earlier OpenBot's settings the
 * move kept and left out, by name only, named once the import is checked and before anything of
 * the earlier OpenBot is removed.
 */
export type Scv1MoveStatus = {
  putBack: Scv1PutBack | null;
  settings: { kept: string[]; leftOut: string[] } | null;
  /**
   * Whether parts of its conversations or recordings never reached the earlier OpenBot's database
   * (`platform_writers::QuarantineShown`), once the move counted them; never how many.
   */
  quarantine?: "nothing" | "some" | "unknown" | null;
  /**
   * What stays in the earlier OpenBot and goes with it, counted once its Platform is held still:
   * kinds and numbers only. The screen reports what it showed (`scv1_move_left_out_shown`); the
   * earlier OpenBot isn't removed while a number wasn't shown.
   */
  leftOut?: LeftOut[] | null;
};

/** How often the move's screen reads `scv1_move_status` while it is up. */
const STATUS_EVERY_MS = 1000;

export type Scv1Carried = {
  licence: { status: string } | null;
  connection: {
    provider: string;
    login: string;
    baseUrl?: string;
    model?: string;
    /**
     * Whether Start reads the key from what this OpenBot keeps (`scv1_move::start_connection`).
     * False for an endpoint that needs no key: Start then sends none, as the AI step would.
     */
    saved?: boolean;
  } | null;
};

export type Scv1Moved = {
  notes: string[];
  leftBehind: string[];
  removedBytes: number | null;
  /** Why this OpenBot's server didn't start again with the delivery settings that came. */
  restartFailed?: string | null;
  /**
   * The removal waits for the person: the notes to read, and the key of this exact move. The
   * earlier OpenBot is stopped, not removed, until they confirm (`MoveConfirm`).
   */
  toConfirm?: ToConfirm | null;
  /** The earlier OpenBot ran while the move waited: the move runs once more, at once. */
  moveAgain?: boolean;
  /**
   * The earlier OpenBot's licence has ended and renewing it needs the person. Nothing was moved:
   * the window asks for it, and the move runs again.
   */
  licenceEnded?: LicenceEnded | null;
};

/** What renewing the earlier OpenBot's licence needs (`LicenceEnded` in desktop_scv1_move.rs). */
type LicenceEnded = {
  said: string;
  reason: RenewalAsks;
  licenceOrganization?: string;
  signedInOrganization?: string;
};

/** `LicenceEnded`, with what the person's last press on its card came to. */
type LicenceAsk = LicenceEnded & {
  /** The agreement's version they accepted that the renewal did not take. */
  refused: string | null;
  /** They accepted, and the sign-in had ended: it starts at once, and the renewal follows. */
  signInNow: boolean;
  /** How many sign-ins in a row still landed in the other organization. */
  again: number;
};

/** The setup window's own cards for a licence that ended, for the earlier OpenBot's. */
function LicenceNeeds({
  ask,
  onAccept,
  onAgain,
}: {
  ask: LicenceAsk;
  onAccept: (version: string) => void;
  onAgain: () => void;
}) {
  if (ask.reason === "authentication-required")
    return (
      <SignInToCopilotKit onSignedIn={onAgain} renewal now={ask.signInNow} />
    );
  if (ask.reason === "eula-acceptance-required")
    return (
      <AcceptTerms
        refused={ask.refused}
        onAccept={onAccept}
        onRetry={onAgain}
        renewal
      />
    );
  return (
    <LicenceElsewhere
      licenceOrganization={ask.licenceOrganization}
      signedInOrganization={ask.signedInOrganization}
      said={null}
      again={ask.again}
      onSignedIn={onAgain}
    />
  );
}

/** The rows of the move itself, after the earlier OpenBot's own start rows. No sign-in here. */
export const SCV1_MOVE_STAGES = [
  { stage: "export", label: "Packing up your Bots and their work" },
  { stage: "upload", label: "Sending it to this OpenBot" },
  { stage: "import", label: "Adding it here" },
  { stage: "verify", label: "Checking everything arrived" },
  { stage: "remove", label: "Removing the earlier OpenBot" },
] as const;

/**
 * What the move doesn't carry, said from its start, before anything is removed: the `history`
 * tables of `scv1_tables.json` a person would miss (the audit trail, usage counts, action records,
 * "Allow for this conversation" answers), and what the learned skills were learned from. All but
 * those answers are saved as files first, with a recording's screenshots and voice notes
 * (`scv1_records.rs`).
 */
export const SCV1_NOT_MOVED =
  "Your earlier OpenBot's activity log, usage history and recorded Bot actions aren't moved into this OpenBot. The learned skills that move come without the record, including recordings, of what each one was learned from. A copy of all of these is saved on this computer before your earlier OpenBot is removed. Your conversations themselves move. Bots ask again for anything you had allowed for one conversation only.";

/**
 * Said above Remove when parts of a conversation never reached the earlier OpenBot's database. Never
 * that the earlier OpenBot can be kept or opened to copy from: this app took its place.
 */
export const SCV1_NEVER_REACHED =
  "Parts of your recent conversations or recordings never reached your earlier OpenBot's database, so they won't move and can't be shown here. Removing your earlier OpenBot deletes them.";

/** Said instead of the removal when that couldn't be counted. */
export const SCV1_NOT_COUNTED =
  "OpenBot couldn't check everything your earlier OpenBot holds, so nothing was removed. Select Retry to try again.";

/**
 * Said for as long as the move runs: the earlier OpenBot's window and routines are off until it
 * ends (`paused_settings`), and so are the parts of its Platform that work by themselves
 * (`platform_writers`). A message sent to it while the move runs may not arrive.
 */
export const SCV1_IN_USE_BY_MOVE =
  "OpenBot on this computer is paused until the move is done. With a lot of data, this can take a while.";

/**
 * Fresh rows for the move. Its source is opened without a sign-in, so that hidden stage is done:
 * a failure before the first progress event then marks the first row shown, not a hidden one.
 */
function scv1Stages(): Stages {
  return { ...freshStages(), "sign-in": { state: "done" } };
}

export function scv1Pending(): Promise<Scv1Pending | null> {
  return invoke<Scv1Pending | null>("scv1_move_pending").catch((error) => {
    // Taken as none: setup shows as it would without an earlier OpenBot.
    console.warn("scv1_move_pending", error);
    return null;
  });
}

/**
 * What of the earlier OpenBot a launch tried again to remove and is still here (`scv1_leftovers`),
 * in the lines the move's result said it in: none when nothing was due or all of it went. Refused:
 * taken as none, and logged.
 */
export function scv1Leftovers(): Promise<string[]> {
  return invoke<string[] | null>("scv1_leftovers").then(
    (lines) => lines ?? [],
    (error) => {
      console.warn("scv1_leftovers", error);
      return [];
    },
  );
}

/**
 * Whether an earlier OpenBot waits to move, read only (`scv1_found`): none of the launch work
 * `scv1_move_pending` starts. For screens that choose where OpenBot runs. Refused: taken as none,
 * and logged.
 */
export function scv1Found(): Promise<boolean> {
  return invoke<boolean>("scv1_found").catch((error) => {
    console.warn("scv1_found", error);
    return false;
  });
}

/**
 * Said where the offer to bring the earlier OpenBot over would be, when it isn't made because that
 * OpenBot already moved to OpenBot Cloud, or the record of its move can't be read
 * (`scv1_moved_to_cloud`). Null: nothing to say. Refused: nothing said, and logged.
 */
export function scv1MovedToCloud(): Promise<string | null> {
  return invoke<string | null>("scv1_moved_to_cloud").catch((error) => {
    console.warn("scv1_moved_to_cloud", error);
    return null;
  });
}

/**
 * The AI connection the earlier OpenBot ran on, as Start takes it: its key stays saved, unless the
 * carry says there is none (an endpoint that needs no key).
 */
export function scv1Choice(carried: Scv1Carried | null): ModelChoice | null {
  const connection = carried?.connection;
  if (!connection) return null;
  return {
    provider: connection.provider,
    login: connection.login as ModelChoice["login"],
    baseUrl: connection.baseUrl,
    model: connection.model,
    saved: connection.saved !== false,
  };
}

/** Carrying the licence and AI over, between Prepare and the account step. */
export function Scv1Carry({
  root,
  onDone,
}: {
  root: string;
  onDone: (carried: Scv1Carried) => void;
}) {
  const [problem, setProblem] = useState<Problem | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const carry = useCallback(() => {
    setProblem(null);
    invoke<Scv1Carried>("scv1_move_carry", { root }).then(
      (carried) => done.current(carried),
      (error) => setProblem(asProblem(error)),
    );
  }, [root]);
  useEffect(carry, [carry]);
  return (
    <SetupPage heading="Bringing over your earlier OpenBot">
      {problem ? (
        <>
          <InlineFailure problem={problem} />
          <EarlierVersion>
            <button type="button" onClick={carry}>
              Retry
            </button>
          </EarlierVersion>
        </>
      ) : (
        <StatusLine working>
          Bringing over your licence and AI sign-in.
        </StatusLine>
      )}
    </SetupPage>
  );
}

/**
 * Parts of this OpenBot from before still run and couldn't be stopped (`Scv1Pending.blocked`): the
 * shell's sentence, and Retry, which asks the shell to look again.
 */
export function Scv1Blocked({
  said,
  onRetry,
}: {
  said: string;
  onRetry: () => void;
}) {
  return (
    <SetupPage heading="Bringing over your earlier OpenBot">
      <InlineFailure problem={{ said }} />
      <div className="row">
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      </div>
    </SetupPage>
  );
}

/**
 * The move done, before Start: what to sign in to or set again (`notes`), and, when this OpenBot's
 * server didn't start again with the delivery settings that came, that step failed with Try again.
 * The move itself stands either way.
 */
export function Scv1MoveResult({
  moved,
  onDone,
}: {
  moved: Scv1Moved;
  onDone: () => void;
}) {
  const [failed, setFailed] = useState<Problem | null>(
    moved.restartFailed ? { said: moved.restartFailed } : null,
  );
  const [restarting, setRestarting] = useState(false);
  const tryAgain = () => {
    setRestarting(true);
    invoke("scv1_restart_for_delivery").then(
      () => {
        setRestarting(false);
        setFailed(null);
      },
      (error) => {
        setRestarting(false);
        setFailed(asProblem(error));
      },
    );
  };
  // The restart's failure and the actions are pinned under the notes, in view however many there are.
  return (
    <SetupPage
      heading="Your earlier OpenBot moved here"
      footer={
        <>
          {restarting ? (
            <StatusLine>
              Starting OpenBot again with your delivery settings…
            </StatusLine>
          ) : (
            failed && <InlineFailure problem={failed} />
          )}
          <div className="row">
            {!restarting && failed && (
              <button type="button" onClick={tryAgain}>
                Try again
              </button>
            )}
            <button type="button" disabled={restarting} onClick={onDone}>
              Continue
            </button>
          </div>
        </>
      }
    >
      {moved.notes.map((note) => (
        <StatusLine key={note} working={false}>
          {note}
        </StatusLine>
      ))}
      <StillHere lines={moved.leftBehind} />
    </SetupPage>
  );
}

/**
 * What of the earlier OpenBot is still on this computer, each in its own line. Nothing: none.
 *
 * An update the earlier OpenBot downloaded and kept no record of stays until the person removes it:
 * the shell names its line (`scv1_downloaded_update`), and Remove it beside that line removes it
 * (`scv1_remove_downloaded_update`), the press being the person's go-ahead. What the shell answers
 * takes the line's place: none when it went, or the line with why it stayed.
 */
function StillHere({ lines: said }: { lines: string[] }) {
  const [lines, setLines] = useState(said);
  const [offer, setOffer] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  useEffect(() => setLines(said), [said]);
  useEffect(() => {
    let live = true;
    invoke<string | null>("scv1_downloaded_update").then(
      (line) => {
        if (live) setOffer(line ?? null);
      },
      (error) => console.warn("scv1_downloaded_update", error),
    );
    return () => {
      live = false;
    };
  }, []);
  const remove = (line: string) => {
    setRemoving(true);
    invoke<string | null>("scv1_remove_downloaded_update").then(
      (now) => {
        setRemoving(false);
        setOffer(now ?? null);
        setLines((current) =>
          current.flatMap((left) =>
            left === line ? (now ? [now] : []) : [left],
          ),
        );
      },
      (error) => {
        setRemoving(false);
        console.warn("scv1_remove_downloaded_update", error);
      },
    );
  };
  if (lines.length === 0) return null;
  return (
    <section aria-label="Still on this computer">
      <p>Some of your earlier OpenBot is still on this computer:</p>
      {lines.map((left) => (
        <div key={left} className="row">
          <StatusLine working={false}>{left}</StatusLine>
          {offer !== null && left === offer && (
            <button
              type="button"
              disabled={removing}
              onClick={() => remove(left)}
            >
              Remove it
            </button>
          )}
        </div>
      ))}
    </section>
  );
}

/**
 * A later launch's try at removing what the move's removal left, when some of it is still here
 * (`scv1Leftovers`): said in the same lines before OpenBot shows, with Continue.
 */
export function Scv1LeftoversResult({
  lines,
  onContinue,
}: {
  lines: string[];
  onContinue: () => void;
}) {
  return (
    <SetupPage
      heading="Your earlier OpenBot"
      footer={
        <div className="row">
          <button type="button" onClick={onContinue}>
            Continue
          </button>
        </div>
      }
    >
      <StillHere lines={lines} />
    </SetupPage>
  );
}

/** Whether the move's end has anything to say before Start. */
function saysSomething(moved: Scv1Moved): boolean {
  return (
    moved.notes.length > 0 ||
    moved.leftBehind.length > 0 ||
    Boolean(moved.restartFailed)
  );
}

/**
 * The kind of a move that stopped at the same as the try before it, so the person may go on without
 * it (`CAN_GO_ON` in desktop_scv1_move.rs).
 */
const CAN_GO_ON = "earlier-can-stay";

/** What the move leaves out, and the shell told of it only once it is on the page. */
function LeftOutLines({ left }: { left: LeftOut[] }) {
  // Read every second: the same numbers are reported once.
  const shown = JSON.stringify(left);
  useEffect(() => {
    const drawn: LeftOut[] = JSON.parse(shown);
    if (drawn.length === 0) return;
    invoke("scv1_move_left_out_shown", { shown: drawn }).catch((error) =>
      console.warn("scv1_move_left_out_shown", error),
    );
  }, [shown]);
  return leftOutSaid(left).map((said) => (
    <StatusLine key={said} working={false}>
      {said}
    </StatusLine>
  ));
}

/** Putting the earlier OpenBot back, in a line: under way, done, or how to start it by hand. */
function PutBackLine({ putBack }: { putBack: Scv1PutBack }) {
  if (putBack.state === "restoring")
    return <StatusLine>Starting your earlier OpenBot again…</StatusLine>;
  if (putBack.state === "failed")
    return <InlineFailure problem={{ said: putBack.said }} />;
  return <StatusLine working={false}>{putBack.said}</StatusLine>;
}

/**
 * The move, with this OpenBot running. `starting` are the earlier OpenBot's own start rows (its
 * engine, its update to this release), as Start's rows say them. A move that isn't verified says
 * why in one sentence and offers Retry: nothing of the earlier OpenBot was deleted, and this one
 * doesn't go on until the move is done. Beside Retry, the way back to the earlier OpenBot's own app
 * (`EarlierVersion`). Only when a Retry stopped at the same (`CAN_GO_ON`) can the
 * person go on without it, and then the earlier OpenBot stays.
 */
export function Scv1MoveRun({
  root,
  starting,
  putBack: putBackAtLaunch = null,
  putBackDue = false,
  onDone,
}: {
  root: string;
  starting: Progress[];
  /** The put-back `scv1_move_pending` said at launch, until `scv1_move_status` says more. */
  putBack?: Scv1PutBack | null;
  /** `scv1_move_pending` said a put-back was due at this launch, with a status or none. */
  putBackDue?: boolean;
  onDone: (moved: Scv1Moved) => void;
}) {
  const [stages, setStages] = useState<Stages>(scv1Stages);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [putBack, setPutBack] = useState<Scv1PutBack | null>(putBackAtLaunch);
  const [settings, setSettings] = useState<Scv1MoveStatus["settings"]>(null);
  const [leftOut, setLeftOut] = useState<LeftOut[]>([]);
  const [quarantine, setQuarantine] =
    useState<Scv1MoveStatus["quarantine"]>(null);
  // The move waits while the earlier OpenBot is put back: the shell refuses one beside it.
  const restoring = putBack?.state === "restoring";
  // A launch that put the earlier OpenBot back after a move that failed doesn't move again on its
  // own: the person presses Retry once it's back (or once they've started it themselves). Never
  // on what the status says later: a put-back that ends "in use" leaves nothing to say, and a move
  // then would take down the earlier OpenBot the person just started by hand. Nor on a status at
  // all: one that ended before launch read it left none, and only `putBackDue` says it was due.
  const fromPutBack = (putBackAtLaunch !== null || putBackDue) && attempt === 0;

  useEffect(() => {
    let alive = true;
    const read = () =>
      invoke<Scv1MoveStatus | null>("scv1_move_status").then(
        (status) => {
          if (!alive || !status) return;
          setPutBack(status.putBack);
          // Names only. Kept once said: a Retry clears them in the shell until named again.
          if (status.settings) setSettings(status.settings);
          if (status.quarantine) setQuarantine(status.quarantine);
          if (status.leftOut) setLeftOut(status.leftOut);
        },
        (error) => console.warn("scv1_move_status", error),
      );
    void read();
    const every = setInterval(read, STATUS_EVERY_MS);
    return () => {
      alive = false;
      clearInterval(every);
    };
  }, []);
  // What moves but must be connected again here, said as the move begins.
  const [reconnect, setReconnect] = useState<string | null>(null);
  // The move done, with something to say before Start: what to sign in to or set again, or a
  // restart for delivery that failed.
  const [result, setResult] = useState<Scv1Moved | null>(null);
  // The removal waits for the person to read the notes and confirm.
  const [toConfirm, setToConfirm] = useState<ToConfirm | null>(null);
  // The earlier OpenBot's licence has ended: what renewing it needs from the person.
  const [licence, setLicence] = useState<LicenceAsk | null>(null);
  // The agreement accepted on that card, for the renewal it was accepted for and no other.
  const accepted = useRef<string | null>(null);
  const elsewhere = useRef(0);
  // The person chose to go on without what can't be moved, for the next run and no other.
  const goOn = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` runs it again on Retry.
  useEffect(() => {
    if (fromPutBack || restoring) return;
    let alive = true;
    const carried = accepted.current;
    const without = goOn.current;
    goOn.current = false;
    setProblem(null);
    setLicence(null);
    setQuarantine((was) => (was === "unknown" ? null : was));
    setStages(scv1Stages());
    const stop = listen<MoveProgress>("move:progress", (event) => {
      if (alive) setStages((now) => advance(now, event.payload));
    });
    const reconnecting = listen<string>("scv1:reconnect", (event) => {
      if (alive) setReconnect(event.payload);
    });
    invoke<Scv1Moved>("scv1_move_run", {
      root,
      ...(carried === null ? {} : { acceptedEulaVersion: carried }),
      ...(without ? { goOn: true } : {}),
    }).then(
      (moved) => {
        if (!alive) return;
        const ended = moved.licenceEnded;
        const signInNow =
          carried !== null && ended?.reason === "authentication-required";
        // Kept over the sign-in that renewal needs first; used up by anything else.
        if (!signInNow) accepted.current = null;
        elsewhere.current =
          ended?.reason === "other-organization" ? elsewhere.current + 1 : 0;
        if (ended) {
          setLicence({
            ...ended,
            refused:
              ended.reason === "eula-acceptance-required" ? carried : null,
            signInNow,
            again: Math.max(0, elsewhere.current - 1),
          });
          return;
        }
        if (moved.moveAgain) {
          setAttempt((n) => n + 1);
          return;
        }
        if (moved.toConfirm) {
          const asked = moved.toConfirm;
          // The status is read first, so the removal screen opens with what it says.
          void invoke<Scv1MoveStatus | null>("scv1_move_status")
            .catch((error) => {
              console.warn("scv1_move_status", error);
              return null;
            })
            .then((status) => {
              if (!alive) return;
              const counted = status?.quarantine ?? null;
              setQuarantine(counted);
              // Only a count the move made opens the removal screen.
              if (counted !== "nothing" && counted !== "some") {
                setStages((now) => stopped(now));
                setProblem({ said: SCV1_NOT_COUNTED });
                return;
              }
              setToConfirm(asked);
            });
          return;
        }
        setToConfirm(null);
        if (saysSomething(moved)) setResult(moved);
        else done.current(moved);
      },
      (error) => {
        if (!alive) return;
        accepted.current = null;
        setStages((now) => stopped(now));
        setProblem(asProblem(error));
      },
    );
    return () => {
      alive = false;
      stop.then((unlisten) => unlisten());
      reconnecting.then((unlisten) => unlisten());
    };
  }, [root, attempt, fromPutBack, restoring]);

  // Asked before the earlier OpenBot is removed; confirmed, the move runs again to finish it.
  if (
    toConfirm &&
    !problem &&
    (quarantine === "nothing" || quarantine === "some")
  )
    return (
      <MoveConfirm
        toConfirm={toConfirm}
        onConfirmed={() => setAttempt((n) => n + 1)}
        notMoved={SCV1_NOT_MOVED}
        native
        beforeRemove={quarantine === "some" ? SCV1_NEVER_REACHED : null}
      />
    );
  if (result)
    return (
      <Scv1MoveResult moved={result} onDone={() => done.current(result)} />
    );
  // What stopped and Retry are pinned under the rows, never scrolled with them: in the Mac's
  // 1000x633 window they were drawn below it, out of the wheel's reach.
  return (
    <SetupPage
      heading="Moving your earlier OpenBot here"
      footer={
        licence ? (
          <>
            <p>{licence.said}</p>
            <LicenceNeeds
              ask={licence}
              onAccept={(version) => {
                accepted.current = version;
                setAttempt((n) => n + 1);
              }}
              onAgain={() => setAttempt((n) => n + 1)}
            />
          </>
        ) : (
          (fromPutBack || problem) && (
            <>
              {fromPutBack &&
                (putBack ? (
                  <PutBackLine putBack={putBack} />
                ) : (
                  <StatusLine working={false}>
                    Your earlier OpenBot is still here. Select Retry to move it.
                  </StatusLine>
                ))}
              {problem && <InlineFailure problem={problem} />}
              {problem?.kind === CAN_GO_ON && (
                <p>
                  You can also go on without them. Everything else moves, and
                  your earlier OpenBot stays on this computer, complete and
                  stopped, until you remove it in Settings.
                </p>
              )}
              <EarlierVersion disabled={restoring}>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Retry
                </button>
                {problem?.kind === CAN_GO_ON && (
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => {
                      goOn.current = true;
                      setAttempt((n) => n + 1);
                    }}
                  >
                    Go on without them
                  </button>
                )}
              </EarlierVersion>
            </>
          )
        )
      }
    >
      {/* First, so they're in view before the earlier OpenBot is removed: names, never values. */}
      {settings && settings.kept.length > 0 && (
        <StatusLine working={false}>
          Settings kept from your earlier OpenBot: {settings.kept.join(", ")}.
        </StatusLine>
      )}
      {settings && settings.leftOut.length > 0 && (
        <StatusLine working={false}>
          Settings left out, to set again here: {settings.leftOut.join(", ")}.
        </StatusLine>
      )}
      {!problem && !licence && !fromPutBack && (
        <StatusLine working={false}>{SCV1_IN_USE_BY_MOVE}</StatusLine>
      )}
      <StatusLine working={false}>{SCV1_NOT_MOVED}</StatusLine>
      <LeftOutLines left={leftOut} />
      {reconnect && <StatusLine working={false}>{reconnect}</StatusLine>}
      {/* With its licence ended the move hasn't started: no row of it failed. */}
      {!licence && (
        <SetupProgress
          steps={[...starting, ...stageRows(stages, SCV1_MOVE_STAGES)]}
          label="Move progress"
        />
      )}
    </SetupPage>
  );
}
