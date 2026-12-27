import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  advance,
  freshStages,
  type MoveProgress,
  type Stages,
  stageRows,
  stopped,
} from "./MoveToCloud";
import { MoveConfirm, type ToConfirm } from "./MoveConfirm";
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
};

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
 * "Allow for this conversation" answers).
 */
export const SCV1_NOT_MOVED =
  "Your earlier OpenBot's activity log, usage history and recorded Bot actions aren't moved. They're deleted when your earlier OpenBot is removed. Bots ask again for anything you had allowed for one conversation only.";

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
          <div className="row">
            <button type="button" onClick={carry}>
              Retry
            </button>
          </div>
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
    </SetupPage>
  );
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
 * why in one sentence and offers Retry, and nothing else: nothing of the earlier OpenBot was
 * deleted, and this one doesn't go on until the move is done.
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
  const done = useRef(onDone);
  done.current = onDone;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` runs it again on Retry.
  useEffect(() => {
    if (fromPutBack || restoring) return;
    let alive = true;
    setProblem(null);
    setStages(scv1Stages());
    const stop = listen<MoveProgress>("move:progress", (event) => {
      if (alive) setStages((now) => advance(now, event.payload));
    });
    const reconnecting = listen<string>("scv1:reconnect", (event) => {
      if (alive) setReconnect(event.payload);
    });
    invoke<Scv1Moved>("scv1_move_run", { root }).then(
      (moved) => {
        if (!alive) return;
        if (moved.moveAgain) {
          setAttempt((n) => n + 1);
          return;
        }
        if (moved.toConfirm) {
          setToConfirm(moved.toConfirm);
          return;
        }
        setToConfirm(null);
        if (moved.notes.length > 0 || moved.restartFailed) setResult(moved);
        else done.current(moved);
      },
      (error) => {
        if (!alive) return;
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
  if (toConfirm && !problem)
    return (
      <MoveConfirm
        toConfirm={toConfirm}
        onConfirmed={() => setAttempt((n) => n + 1)}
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
            <div className="row">
              <button
                type="button"
                disabled={restoring}
                onClick={() => setAttempt((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          </>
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
      <StatusLine working={false}>{SCV1_NOT_MOVED}</StatusLine>
      {reconnect && <StatusLine working={false}>{reconnect}</StatusLine>}
      <SetupProgress
        steps={[...starting, ...stageRows(stages, SCV1_MOVE_STAGES)]}
        label="Move progress"
      />
    </SetupPage>
  );
}
