import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { formatDownloadBytes, StatusLine } from "./SetupProgress";

/**
 * A native part on its way in, as the shell reports it (`native_part_progress.rs`): OpenBot's own
 * runtime at Prepare, the Agent Computer at the first Start. `done` of `total` bytes of the stage;
 * `total` is 0 when unknown. A tester watched "Starting the local services…" for minutes, with
 * nothing moving, while the Agent Computer (about 1.8 GB) downloaded behind it.
 */
export type NativePart = {
  part: "runtime" | "guest";
  phase: "downloading" | "checking" | "installing" | "starting";
  done: number;
  total: number;
};

export const NATIVE_PART_EVENT = "setup:native-part";

/** The stages a part goes through, shown as steps: the bar is the current one's. */
const STEPS = [
  { phase: "downloading", step: "Download" },
  { phase: "checking", step: "Check" },
  { phase: "installing", step: "Install" },
] as const;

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
    case "starting":
      return "Starting";
  }
}

/** The latest part progress the shell sent, while this is shown. */
function useNativePart(): NativePart | null {
  const [latest, setLatest] = useState<NativePart | null>(null);
  useEffect(() => {
    const stop = listen<NativePart>(NATIVE_PART_EVENT, (event) =>
      setLatest(event.payload),
    );
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  return latest;
}

/**
 * Where the download, check and install of a native part are: the stage in words, its steps, and
 * a bar with the bytes and the percent. With no total (nothing heard yet, or the Computer
 * starting), the spinner and a line instead: no bar claims a fraction it cannot know.
 */
export function NativePartProgress({ waiting }: { waiting: string }) {
  const progress = useNativePart();
  if (!progress) return <StatusLine>{waiting}</StatusLine>;
  const label = said(progress);
  const at = STEPS.findIndex((step) => step.phase === progress.phase);
  if (at === -1 || progress.total <= 0)
    return <StatusLine>{label}…</StatusLine>;
  const done = Math.min(progress.done, progress.total);
  const percent = Math.floor((done / progress.total) * 100);
  const summary = `${formatDownloadBytes(done)} of ${formatDownloadBytes(progress.total)} · ${percent}%`;
  return (
    <div className="native-part">
      <ol className="native-part-steps">
        {STEPS.map(({ phase, step }, index) => (
          <li
            key={phase}
            className={index < at ? "done" : undefined}
            aria-current={index === at ? "step" : undefined}
          >
            {step}
          </li>
        ))}
      </ol>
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
    </div>
  );
}
