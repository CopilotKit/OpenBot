import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import {
  formatDownloadBytes,
  type Progress,
  SetupProgress,
  StatusLine,
} from "./SetupProgress";

/**
 * A native part on its way in, as the shell reports it (`native_part_progress.rs`): OpenBot's own
 * runtime at Prepare, the Agent Computer at Start. `done` of `total` bytes of the stage; `total` is
 * 0 when unknown. A tester watched "Starting the local services…" for minutes, with nothing
 * moving, while the Agent Computer (about 1.8 GB) downloaded behind it.
 */
export type NativePart = {
  part: "runtime" | "guest";
  phase: "downloading" | "checking" | "installing";
  done: number;
  total: number;
};

/** A Start step as the shell lists it (`native_part_progress::START_STEPS`). */
type StartStep = {
  id: string;
  label: string;
  /** The part whose download, check and install this step shows. */
  part?: NativePart["part"];
};

/**
 * Start reached a step (`active`), or finished its last (`done`). Each update carries every step
 * in order, so the window lists the shell's own steps and keeps no list of its own.
 */
type StepUpdate = {
  step: string;
  state: "active" | "done";
  steps: StartStep[];
};

/** What the shell sends on `NATIVE_PART_EVENT`: a part's progress, or a Start step. */
type NativeUpdate = NativePart | StepUpdate;

export const NATIVE_PART_EVENT = "setup:native-part";

/** The stages a part goes through, shown as steps: the bar is the current one's. */
const STAGES = [
  { phase: "downloading", stage: "Download" },
  { phase: "checking", stage: "Check" },
  { phase: "installing", stage: "Install" },
] as const;

type Phase = NativePart["phase"];

function said({ part, phase }: NativePart): string {
  switch (phase) {
    case "downloading":
      return part === "guest"
        ? "Downloading the Agent Computer"
        : "Downloading OpenBot";
    case "checking":
      return "Checking the download";
    case "installing":
      return "Installing";
  }
}

/** Everything heard from the shell while a screen shows it: one model for Prepare and Start. */
type Heard = {
  /** Start's steps, as the shell lists them; none until it reaches the first. */
  steps: StartStep[];
  /** The step Start is on, in `steps`; -1 before the first. */
  at: number;
  /** Start said its last step finished. */
  finished: boolean;
  /** When the current step began. */
  since: number | null;
  /** The latest part progress. */
  part: NativePart | null;
  /** Each part's stages heard: those not heard were already done. */
  stages: Record<NativePart["part"], Phase[]>;
};

const NOTHING: Heard = {
  steps: [],
  at: -1,
  finished: false,
  since: null,
  part: null,
  stages: { runtime: [], guest: [] },
};

function hear(heard: Heard, update: NativeUpdate): Heard {
  if (!("step" in update)) {
    const before = heard.stages[update.part];
    const stages = before.includes(update.phase)
      ? heard.stages
      : { ...heard.stages, [update.part]: [...before, update.phase] };
    return { ...heard, part: update, stages };
  }
  const at = update.steps.findIndex(({ id }) => id === update.step);
  if (at === -1) return heard;
  if (update.state === "done")
    return at === update.steps.length - 1
      ? { ...heard, steps: update.steps, at, finished: true }
      : heard;
  if (at === heard.at && !heard.finished) return heard;
  // A Start that begins again (Retry, or the rollback's second launch) starts the list over.
  const again = at <= heard.at;
  return {
    steps: update.steps,
    at,
    finished: false,
    since: Date.now(),
    part: again ? null : heard.part,
    stages: again ? NOTHING.stages : heard.stages,
  };
}

/*
 * What the shell has said, heard for the whole window rather than by each screen that shows it. A
 * screen listened only once it had drawn, and Start says its first step as soon as it is asked,
 * before the screen listing the steps has drawn: that step was lost, and the screen showed no steps
 * for the whole guest download. Listening starts with the window; a screen shows what was heard.
 */
let heardSoFar: Heard = NOTHING;
const showing = new Set<(heard: Heard) => void>();
let listening = false;

function listenForNativeProgress() {
  if (listening) return;
  listening = true;
  void listen<NativeUpdate>(NATIVE_PART_EVENT, (event) => {
    heardSoFar = hear(heardSoFar, event.payload);
    for (const show of showing) show(heardSoFar);
  }).catch((error) => {
    listening = false;
    console.warn(NATIVE_PART_EVENT, error);
  });
}

/**
 * A native Start begins: what an earlier Start said is forgotten. Called before Start is asked
 * for, so its first step, said at once, is heard.
 */
export function nativeStartBegins() {
  listenForNativeProgress();
  heardSoFar = NOTHING;
  for (const show of showing) show(heardSoFar);
}

/** What the shell has said about native parts and Start. */
function useNativeProgress(): Heard {
  const [heard, setHeard] = useState<Heard>(() => {
    listenForNativeProgress();
    return heardSoFar;
  });
  useEffect(() => {
    showing.add(setHeard);
    // Anything heard between drawing and now.
    setHeard(heardSoFar);
    return () => {
      showing.delete(setHeard);
    };
  }, []);
  return heard;
}

/**
 * A part's download, check and install, and the current stage's bar with its bytes and percent.
 * A stage that never ran says it was already done. Prepare shows it alone, Start inside its row.
 */
function PartProgress({
  part,
  stages,
  finished,
}: {
  part: NativePart | null;
  stages: Phase[];
  finished: boolean;
}) {
  const current =
    !finished && part
      ? STAGES.findIndex(({ phase }) => phase === part.phase)
      : -1;
  const bar = !finished && part && part.total > 0 ? part : null;
  return (
    <div className="native-part">
      <ol
        className="native-part-steps"
        aria-label="Download, check and install"
      >
        {STAGES.map(({ phase, stage }, index) => {
          const done = finished || index < current;
          return (
            <li
              key={phase}
              className={done ? "done" : undefined}
              data-state={
                done ? "done" : index === current ? "active" : "waiting"
              }
              aria-current={index === current ? "step" : undefined}
            >
              {done && !stages.includes(phase)
                ? `${stage}: already installed`
                : stage}
            </li>
          );
        })}
      </ol>
      {bar && <PartBar progress={bar} />}
    </div>
  );
}

function PartBar({ progress }: { progress: NativePart }) {
  const label = said(progress);
  const done = Math.min(progress.done, progress.total);
  const percent = Math.floor((done / progress.total) * 100);
  const summary = `${formatDownloadBytes(done)} of ${formatDownloadBytes(progress.total)} · ${percent}%`;
  return (
    <>
      <p className="native-part-label" role="status">
        {label}
      </p>
      <div className="downloads">
        <progress
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={summary}
          value={percent}
          max={100}
        />
        <span aria-hidden="true">{summary}</span>
      </div>
    </>
  );
}

/**
 * Prepare: where the download, check and install of OpenBot's runtime are. With no total yet, the
 * spinner and a line instead: no bar claims a fraction it cannot know.
 */
export function NativePartProgress({ waiting }: { waiting: string }) {
  const { part, stages } = useNativeProgress();
  if (!part) return <StatusLine>{waiting}</StatusLine>;
  if (part.total <= 0) return <StatusLine>{said(part)}…</StatusLine>;
  return (
    <PartProgress part={part} stages={stages[part.part]} finished={false} />
  );
}

/**
 * Start: its steps in order, in the rows the other setup screens draw, each waiting, in progress
 * (with the time it has taken) or done. A step with a part shows that part's download, check and
 * install inside its row. With the parts already installed, a tester saw only a spinner and
 * "Starting…" for minutes, and asked where the install bar was.
 */
export function NativeStartSteps({ waiting }: { waiting: string }) {
  const heard = useNativeProgress();
  const rows: Progress[] = heard.steps.map(({ label, part }, index) => {
    const done = heard.finished || index < heard.at;
    const running = !done && index === heard.at;
    const stages = part ? heard.stages[part] : [];
    // Something was checked, and nothing was downloaded or installed.
    const already =
      stages.length > 0 &&
      !stages.includes("downloading") &&
      !stages.includes("installing");
    return {
      step: label,
      ok: true,
      detail: "",
      running,
      pending: !done && !running,
      startedAt: running ? (heard.since ?? undefined) : undefined,
      outcome: done && already ? "Already installed" : undefined,
      more:
        part && (done || running) && stages.length > 0 ? (
          <PartProgress
            part={running && heard.part?.part === part ? heard.part : null}
            stages={stages}
            finished={done}
          />
        ) : undefined,
    };
  });
  return (
    <div className="native-start">
      {/* Only until Start names its first step. The line is fixed ("Starting the local
          services…"), so kept above the list it named another step than the one in progress:
          a tester saw it over "Starting the database". The rows say what starts. */}
      {heard.at === -1 && <StatusLine>{waiting}</StatusLine>}
      <SetupProgress steps={rows} label="Starting OpenBot" />
    </div>
  );
}
