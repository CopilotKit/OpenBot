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
 *    and only then removed.
 */
export type Scv1Pending = {
  root: string;
  /** The move began at an earlier launch (its journal has steps done): the relaunch resumes it. */
  resumes?: boolean;
};

export type Scv1Carried = {
  licence: { status: string } | null;
  connection: {
    provider: string;
    login: string;
    baseUrl?: string;
    model?: string;
  } | null;
};

export type Scv1Moved = {
  notes: string[];
  leftBehind: string[];
  removedBytes: number | null;
};

/**
 * The problem kind of a move that failed before anything of the earlier OpenBot moved or was
 * removed (`desktop_scv1_move.rs`): the window offers Start fresh beside Retry.
 */
export const START_FRESH_KIND = "scv1-start-fresh";

/** The rows of the move itself, after the earlier OpenBot's own start rows. No sign-in here. */
export const SCV1_MOVE_STAGES = [
  { stage: "export", label: "Packing up your Bots and their work" },
  { stage: "upload", label: "Sending it to this OpenBot" },
  { stage: "import", label: "Adding it here" },
  { stage: "verify", label: "Checking everything arrived" },
  { stage: "remove", label: "Removing the earlier OpenBot" },
] as const;

/**
 * Fresh rows for the move. Its source is opened without a sign-in, so that hidden stage is done:
 * a failure before the first progress event then marks the first row shown, not a hidden one.
 */
function scv1Stages(): Stages {
  return { ...freshStages(), "sign-in": { state: "done" } };
}

export function scv1Pending(): Promise<Scv1Pending | null> {
  return invoke<Scv1Pending | null>("scv1_move_pending").catch(() => null);
}

/** The AI connection the earlier OpenBot ran on, as Start takes it: its key stays saved. */
export function scv1Choice(carried: Scv1Carried | null): ModelChoice | null {
  const connection = carried?.connection;
  if (!connection) return null;
  return {
    provider: connection.provider,
    login: connection.login as ModelChoice["login"],
    baseUrl: connection.baseUrl,
    model: connection.model,
    saved: true,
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
 * The move, with this OpenBot running. `starting` are the earlier OpenBot's own start rows (its
 * engine, its update to this release), as Start's rows say them.
 */
export function Scv1MoveRun({
  root,
  starting,
  onDone,
  onStartFresh,
}: {
  root: string;
  starting: Progress[];
  onDone: (moved: Scv1Moved) => void;
  onStartFresh: () => void;
}) {
  const [stages, setStages] = useState<Stages>(scv1Stages);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` runs it again on Retry.
  useEffect(() => {
    let alive = true;
    setProblem(null);
    setStages(scv1Stages());
    const stop = listen<MoveProgress>("move:progress", (event) => {
      if (alive) setStages((now) => advance(now, event.payload));
    });
    invoke<Scv1Moved>("scv1_move_run", { root }).then(
      (moved) => {
        if (alive) done.current(moved);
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
    };
  }, [root, attempt]);

  const fresh = problem?.kind === START_FRESH_KIND;
  return (
    <SetupPage heading="Moving your earlier OpenBot here">
      <SetupProgress
        steps={[...starting, ...stageRows(stages, SCV1_MOVE_STAGES)]}
        label="Move progress"
      />
      {problem && (
        <>
          <InlineFailure problem={problem} />
          <div className="row">
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
            {fresh && (
              <button
                type="button"
                className="quiet"
                onClick={() =>
                  void invoke("scv1_move_start_fresh", { root }).then(
                    onStartFresh,
                    (error) => setProblem(asProblem(error)),
                  )
                }
              >
                Start fresh
              </button>
            )}
          </div>
        </>
      )}
    </SetupPage>
  );
}
