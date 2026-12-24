import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { REGULAR } from "./nativeBuild";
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
  /** Why this OpenBot's server didn't start again with the delivery settings that came. */
  restartFailed?: string | null;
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
  return (
    <SetupPage heading="Your earlier OpenBot moved here">
      {moved.notes.map((note) => (
        <StatusLine key={note} working={false}>
          {note}
        </StatusLine>
      ))}
      {restarting ? (
        <StatusLine>
          Starting OpenBot again with your delivery settings…
        </StatusLine>
      ) : (
        failed && (
          <>
            <InlineFailure problem={failed} />
            <div className="row">
              <button type="button" onClick={tryAgain}>
                Try again
              </button>
            </div>
          </>
        )
      )}
      <div className="row">
        <button type="button" disabled={restarting} onClick={onDone}>
          Continue
        </button>
      </div>
    </SetupPage>
  );
}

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
  // What keeps the earlier OpenBot on this computer, said as the move begins.
  const [stays, setStays] = useState<string | null>(null);
  // What moves but must be connected again here, said as the move begins.
  const [reconnect, setReconnect] = useState<string | null>(null);
  // The move done, with something to say before Start: what to sign in to or set again, or a
  // restart for delivery that failed.
  const [result, setResult] = useState<Scv1Moved | null>(null);
  // Gone back to the earlier OpenBot from here: its own screen.
  const [back, setBack] = useState(false);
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
    const staying = listen<string>("scv1:stays", (event) => {
      if (alive) setStays(event.payload);
    });
    const reconnecting = listen<string>("scv1:reconnect", (event) => {
      if (alive) setReconnect(event.payload);
    });
    invoke<Scv1Moved>("scv1_move_run", { root }).then(
      (moved) => {
        if (!alive) return;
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
      staying.then((unlisten) => unlisten());
      reconnecting.then((unlisten) => unlisten());
    };
  }, [root, attempt]);

  const fresh = problem?.kind === START_FRESH_KIND;
  if (back) return <EarlierOpenBot />;
  if (result)
    return (
      <Scv1MoveResult moved={result} onDone={() => done.current(result)} />
    );
  return (
    <SetupPage heading="Moving your earlier OpenBot here">
      {stays && <StatusLine working={false}>{stays}</StatusLine>}
      {reconnect && <StatusLine working={false}>{reconnect}</StatusLine>}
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
          {/* The move stopped the earlier OpenBot again (`move_from_session`). */}
          <GoBack failed onGoneBack={() => setBack(true)} />
        </>
      )}
    </SetupPage>
  );
}

/**
 * What the screens say of the earlier OpenBot and going back to it. Only one of the two OpenBots
 * runs at a time: a sign-in that renews itself, such as ChatGPT's, must never be used by both.
 */
export const EARLIER_SAID = {
  stopped:
    "Your earlier OpenBot is stopped. Its routines and channels don't run while it's stopped. Its data is still there, updated for this version of OpenBot.",
  goBack: "Go back to your earlier OpenBot",
  // Two spaces between the sentences.
  asItWas:
    "This stops this OpenBot and starts your earlier one, on the version the move updated it to.  Anything you did in this OpenBot stays here and doesn't go back with you.",
  // Two spaces between the sentences.
  usedHere:
    "What you did here since the move stays here and doesn't go back with you.  You may have to sign in to some apps again.",
  starting: "Starting your earlier OpenBot…",
  running: "Your earlier OpenBot is running.",
  moveHere: "Move your earlier OpenBot here",
  // Two spaces between the sentences.
  moveHereSaid:
    "What you did here since the move stays here and doesn't go back with you.  You may have to sign in to some apps again.",
  start: "Start your earlier OpenBot",
  tryAgain: "Try again",
  useThis: "Use this OpenBot",
} as const;

/** The earlier OpenBot now (`scv1_earlier_now`). */
export type EarlierNow = {
  /** It is the one the person chose: shown in place of this one. */
  chosen: boolean;
  /** Coming here from it is under way: this one starts once it has stopped. */
  switching: boolean;
  running: boolean;
  starting: boolean;
  /** Why it didn't start at the last try, until the person goes on with this one. */
  problem: string | null;
  /** What to connect again for its routines to be started from outside, in one line. */
  connectAgain?: string | null;
};

export function scv1EarlierNow(): Promise<EarlierNow | null> {
  return invoke<EarlierNow>("scv1_earlier_now").catch(() => null);
}

/**
 * Go back to the earlier OpenBot, after a move that failed (`failed`) or kept it. After a kept
 * move in which this OpenBot was used (`usedHere`), it says what stays here.
 */
export function GoBack({
  failed,
  usedHere = false,
  onGoneBack,
}: {
  failed: boolean;
  usedHere?: boolean;
  onGoneBack: () => void;
}) {
  const [going, setGoing] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const goBack = () => {
    setGoing(true);
    setProblem(null);
    invoke("scv1_go_back").then(onGoneBack, (error) => {
      setGoing(false);
      setProblem(asProblem(error));
    });
  };
  return (
    <section aria-label="Your earlier OpenBot">
      <p className="footnote">{EARLIER_SAID.stopped}</p>
      {going ? (
        <StatusLine>{EARLIER_SAID.starting}</StatusLine>
      ) : (
        <>
          <div className="row">
            <button type="button" className="quiet" onClick={goBack}>
              {EARLIER_SAID.goBack}
            </button>
          </div>
          <p className="footnote">
            {!failed && usedHere ? EARLIER_SAID.usedHere : EARLIER_SAID.asItWas}
          </p>
        </>
      )}
      {problem && <InlineFailure problem={problem} />}
    </section>
  );
}

/**
 * The earlier OpenBot, as the one that runs on this computer: running, starting or stopped, with
 * Stop, Start and Move your earlier OpenBot here. This OpenBot doesn't start meanwhile
 * (`scv1_go_back::this_may_start`).
 */
export function EarlierOpenBot({
  readEveryMs = 2000,
}: {
  readEveryMs?: number;
}) {
  const [now, setNow] = useState<EarlierNow | null>(null);
  const [busy, setBusy] = useState<"stop" | "start" | "move" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void scv1EarlierNow().then((found) => {
        if (alive && found) setNow(found);
      });
    read();
    const timer = setInterval(read, readEveryMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [readEveryMs]);
  const act = (what: "stop" | "start" | "move", command: string) => {
    setBusy(what);
    setProblem(null);
    invoke(command).then(
      () => {
        setBusy(null);
        // This OpenBot starts, and the move runs, from the setup screens.
        if (what === "move") window.location.reload();
      },
      (error) => {
        setBusy(null);
        setProblem(asProblem(error));
      },
    );
  };
  const starting = busy === "start" || now?.starting === true;
  const running = !starting && now?.running === true;
  // Running, the window shows its own app: this screen is for the
  // moments in between, and for when its app can't be shown.
  useEffect(() => {
    if (running) void invoke("scv1_show_earlier").catch(() => {});
  }, [running]);
  const connectAgain = now?.connectAgain ?? null;
  return (
    <SetupPage heading="Your earlier OpenBot">
      {starting ? (
        <StatusLine>{EARLIER_SAID.starting}</StatusLine>
      ) : running ? (
        <StatusLine working={false}>{EARLIER_SAID.running}</StatusLine>
      ) : (
        <p className="footnote">{EARLIER_SAID.stopped}</p>
      )}
      {running && connectAgain && (
        <StatusLine working={false}>{connectAgain}</StatusLine>
      )}
      {!starting && !running && now?.problem && (
        <InlineFailure problem={{ said: now.problem }} />
      )}
      {problem && <InlineFailure problem={problem} />}
      <div className="row">
        {running && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => act("stop", "stop_openbot_from_status")}
          >
            Stop
          </button>
        )}
        {!running && !starting && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => act("start", "scv1_go_back")}
          >
            {EARLIER_SAID.start}
          </button>
        )}
        <button
          type="button"
          className="quiet"
          disabled={busy !== null || starting}
          onClick={() => act("move", "scv1_move_here_again")}
        >
          {EARLIER_SAID.moveHere}
        </button>
      </div>
      <p className="footnote">{EARLIER_SAID.moveHereSaid}</p>
    </SetupPage>
  );
}

/**
 * Going back didn't start the earlier OpenBot, wherever it was asked (the failed move's screen,
 * Settings → Computer): why, with a way to try again, or to go on with this OpenBot, which then
 * starts as ever. Neither runs meanwhile.
 */
export function EarlierDidntStart({
  problem,
  onUseThis,
  onGoneBack,
}: {
  problem: string;
  onUseThis: () => void;
  /** Gone back: the screen reads the earlier OpenBot again. */
  onGoneBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Problem>({ said: problem });
  const tryAgain = () => {
    setBusy(true);
    invoke("scv1_go_back").then(onGoneBack, (error) => {
      setBusy(false);
      setFailed(asProblem(error));
    });
  };
  const useThis = () => {
    void invoke("scv1_earlier_dismiss")
      .catch(() => {})
      .then(onUseThis);
  };
  return (
    <SetupPage heading="Your earlier OpenBot">
      {busy ? (
        <StatusLine>{EARLIER_SAID.starting}</StatusLine>
      ) : (
        <>
          <InlineFailure problem={failed} />
          <p className="footnote">{EARLIER_SAID.stopped}</p>
          <div className="row">
            <button type="button" onClick={tryAgain}>
              {EARLIER_SAID.tryAgain}
            </button>
            <button type="button" className="quiet" onClick={useThis}>
              {EARLIER_SAID.useThis}
            </button>
          </div>
        </>
      )}
    </SetupPage>
  );
}

/**
 * The setup window, unless the earlier OpenBot is the one that runs: then its own screen, and
 * none of setup's launch checks or Start, which would start this one beside it. While coming here
 * from it is under way, a line until it has stopped. A Regular build has no earlier OpenBot.
 */
export function EarlierGate({ children }: { children: ReactNode }) {
  const [now, setNow] = useState<EarlierNow | null | undefined>(
    REGULAR ? null : undefined,
  );
  useEffect(() => {
    if (REGULAR) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () =>
      void scv1EarlierNow().then((found) => {
        if (!alive) return;
        setNow(found);
        if (found?.switching) timer = setTimeout(read, 1000);
      });
    read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  if (now === undefined) return null;
  if (now?.chosen) return <EarlierOpenBot />;
  if (now?.problem)
    return (
      <EarlierDidntStart
        problem={now.problem}
        onUseThis={() => setNow({ ...now, problem: null })}
        onGoneBack={() => void scv1EarlierNow().then(setNow)}
      />
    );
  if (now?.switching)
    return (
      <SetupPage heading="Your earlier OpenBot">
        <StatusLine>Stopping your earlier OpenBot…</StatusLine>
      </SetupPage>
    );
  return <>{children}</>;
}
