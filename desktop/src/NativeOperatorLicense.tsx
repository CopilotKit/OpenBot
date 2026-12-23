import { invoke } from "@tauri-apps/api/core";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useReducer,
  useRef,
} from "react";
import { NativePartProgress } from "./NativePartProgress";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { SetupPage } from "./SetupPage";

type LicenseStatus = "preparing" | "missing" | "valid" | "expired";
type Status = { status: LicenseStatus };
const STATUS = "native_operator_license_status";
const STATUS_WAIT_MS = 10_000;
const STATUS_TIMEOUT = "OpenBot did not hear back from the local installation.";
const UNVERIFIED = "OpenBot could not verify the prepared native installation.";

/** What a status read came back with. */
type Outcome =
  | { said: "status"; status: LicenseStatus; unverified: boolean }
  | { said: "legacy" }
  | { said: "problem"; problem: Problem };

/**
 * Everything the screen shows, in one value that only `step` changes, so every order of status
 * reads and imports ends in a state this type allows.
 */
type Screen = {
  /** Nothing heard yet (this may be a legacy build), a shell with no license step, or a status. */
  license:
    | { at: "unknown" }
    | { at: "legacy" }
    | { at: "known"; status: LicenseStatus };
  /** The status read whose answer counts. Any other read's answer is out of date. */
  reading: number | null;
  /**
   * Whether the status on screen is current. `failed`: the latest read failed or gave no
   * answer in time. `dropped`: a failed import made a read out of date, so nothing current was
   * read. Either way, Retry reads again.
   */
  check:
    | { at: "current" }
    | { at: "failed"; problem: Problem }
    | { at: "dropped" };
  /**
   * The import. While one runs, the read answers that arrive are held in it, not shown: `dropped`
   * if a read was made out of date, `failed` if one failed. The last failed import's problem
   * stays until the next import.
   */
  import:
    | { at: "idle" }
    | { at: "running"; dropped: boolean; failed: Problem | null }
    | { at: "failed"; problem: Problem };
};

type Event =
  | { did: "read"; id: number }
  /** `final` is false for the 10-second wait running out: the read's own answer still counts. */
  | { did: "read answered"; id: number; outcome: Outcome; final: boolean }
  | { did: "import" }
  | { did: "import answered"; status: LicenseStatus }
  | { did: "import failed"; problem: Problem };

const START: Screen = {
  license: { at: "unknown" },
  reading: null,
  check: { at: "current" },
  import: { at: "idle" },
};

function step(screen: Screen, event: Event): Screen {
  switch (event.did) {
    case "read":
      return { ...screen, reading: event.id };
    case "read answered": {
      if (screen.reading !== event.id) return screen;
      const { outcome } = event;
      const now = { ...screen, reading: event.final ? null : screen.reading };
      if (now.import.at === "running") {
        // The import's answer is newer than this read: hold what the read said until it comes.
        // Only the latest answer is held, so a later answer replaces an earlier problem.
        return {
          ...now,
          import:
            outcome.said === "problem"
              ? { ...now.import, failed: outcome.problem }
              : { ...now.import, dropped: true, failed: null },
        };
      }
      if (outcome.said === "legacy")
        return { ...now, license: { at: "legacy" }, check: { at: "current" } };
      if (outcome.said === "status")
        return {
          ...now,
          license: { at: "known", status: outcome.status },
          // A good answer clears what a read said, never an import's problem.
          check: outcome.unverified
            ? { at: "failed", problem: { said: UNVERIFIED } }
            : { at: "current" },
        };
      // A read that fails never hides a verified license, nor adds Retry beside it.
      if (now.license.at === "known" && now.license.status === "valid")
        return now;
      return { ...now, check: { at: "failed", problem: outcome.problem } };
    }
    case "import":
      if (screen.import.at === "running") return screen;
      // Every read started before the import is out of date from now on.
      return {
        ...screen,
        reading: null,
        import: {
          at: "running",
          dropped: screen.reading !== null,
          failed: null,
        },
      };
    case "import answered":
      if (screen.import.at !== "running") return screen;
      // Newer than every read started before it answered: those reads never count.
      return {
        ...screen,
        reading: null,
        license: { at: "known", status: event.status },
        check: { at: "current" },
        import: { at: "idle" },
      };
    case "import failed": {
      const running = screen.import;
      if (running.at !== "running") return screen;
      // A read that failed during the import, or before it, keeps its problem, except beside a
      // verified license, where a read failure is only logged. A read the import made out of
      // date, or one still in flight that is now out of date, leaves the status unread. Either
      // way the screen offers Retry.
      const verified =
        screen.license.at === "known" && screen.license.status === "valid";
      const check: Screen["check"] =
        running.failed && !verified
          ? { at: "failed", problem: running.failed }
          : screen.check.at === "failed"
            ? screen.check
            : running.dropped || screen.reading !== null
              ? { at: "dropped" }
              : screen.check;
      return {
        ...screen,
        reading: null,
        check,
        import: { at: "failed", problem: event.problem },
      };
    }
  }
}

export function NativeOperatorLicense({
  preparation,
  failure,
  onRetry,
  onContinue,
  alternative,
  children,
}: {
  preparation: "preparing" | "complete" | "failed" | undefined;
  failure: Problem | null;
  onRetry: () => void;
  onContinue: () => void;
  /** The other way to get a license: signing in to CopilotKit for the free evaluation one. */
  alternative?: ReactNode;
  children: ReactNode;
}) {
  const [screen, dispatch] = useReducer(step, START);
  const field = useRef<HTMLInputElement>(null);
  const reads = useRef(0);
  // Stops the 10-second wait of the latest read.
  const stopWaiting = useRef(() => {});

  // Read on arrival, when preparation changes, and on each Retry.
  const readStatus = useCallback(() => {
    stopWaiting.current();
    reads.current += 1;
    const id = reads.current;
    dispatch({ did: "read", id });
    const answered = (outcome: Outcome, final = true) => {
      if (final) clearTimeout(timer);
      dispatch({ did: "read answered", id, outcome, final });
    };
    // A shell that never answers must not leave the window blank.
    const timer = setTimeout(() => {
      console.warn(STATUS, STATUS_TIMEOUT);
      answered({ said: "problem", problem: { said: STATUS_TIMEOUT } }, false);
    }, STATUS_WAIT_MS);
    stopWaiting.current = () => clearTimeout(timer);
    invoke<Status | null>(STATUS).then(
      (answer) =>
        answered(
          answer
            ? {
                said: "status",
                status: answer.status,
                unverified:
                  answer.status === "preparing" && preparation === "complete",
              }
            : { said: "legacy" },
        ),
      (error: unknown) => {
        if (String(error).toLowerCase() === `command ${STATUS} not found`) {
          answered({ said: "legacy" });
          return;
        }
        console.warn(STATUS, error);
        answered({ said: "problem", problem: asProblem(error) });
      },
    );
  }, [preparation]);

  useEffect(() => {
    readStatus();
    return () => stopWaiting.current();
  }, [readStatus]);

  const { license, check } = screen;
  if (license.at === "legacy") return children;
  // Until the shell answers, this may be a legacy build: show nothing rather than the license screen.
  if (license.at === "unknown" && check.at === "current") return null;

  const submitting = screen.import.at === "running";
  async function importLicense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = field.current;
    if (!input?.value || submitting) return;
    const token = input.value;
    input.value = "";
    dispatch({ did: "import" });
    try {
      const answer = await invoke<Status>("native_operator_license_import", {
        token,
      });
      dispatch({ did: "import answered", status: answer.status });
    } catch (error) {
      dispatch({ did: "import failed", problem: asProblem(error) });
    }
  }

  const status = license.at === "known" ? license.status : undefined;
  const readyToImport = status !== undefined && status !== "preparing";
  // Preparation's own Retry covers a failed preparation.
  const canRetryRead = check.at !== "current" && preparation !== "failed";
  // No answer yet: this may still be a legacy build, so it is not the license screen.
  const unknown = license.at === "unknown";
  // The license heading and its instruction come only with the field: while preparation runs
  // (or failed), there is nothing to type the license into yet.
  return (
    <SetupPage
      heading={
        unknown
          ? "Checking this installation"
          : readyToImport
            ? "Deployment license"
            : "Getting OpenBot ready on this computer"
      }
      lede={
        unknown
          ? "OpenBot could not check this installation yet."
          : readyToImport
            ? "Enter the license your operator issued for this installation."
            : "OpenBot is downloading what it needs and setting up on this computer. Then you enter the license your operator issued."
      }
      footer={
        status === "valid" && (
          <div className="row">
            <button type="button" onClick={onContinue} disabled={submitting}>
              Continue
            </button>
          </div>
        )
      }
    >
      {readyToImport ? (
        <form onSubmit={importLicense}>
          <div className="field">
            <label htmlFor="native-operator-license">
              Operator-issued license
            </label>
            <input
              id="native-operator-license"
              ref={field}
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={16_384}
              disabled={submitting}
            />
          </div>
          <div className="row">
            <button type="submit" disabled={submitting}>
              {submitting ? "Verifying…" : "Import license"}
            </button>
          </div>
        </form>
      ) : check.at === "current" && preparation !== "failed" ? (
        <NativePartProgress waiting="Preparing the local installation…" />
      ) : null}
      {status === "valid" && <p role="status">Deployment license verified.</p>}
      {status === "expired" && (
        <p role="status">The saved deployment license has expired.</p>
      )}
      {screen.import.at === "failed" && (
        <InlineFailure problem={screen.import.problem} />
      )}
      {check.at === "failed" && <InlineFailure problem={check.problem} />}
      {canRetryRead && (
        <div className="row">
          <button type="button" onClick={() => readStatus()}>
            Retry
          </button>
        </div>
      )}
      {preparation === "failed" && failure && (
        <InlineFailure problem={failure} />
      )}
      {preparation === "failed" && (
        <div className="row">
          <button type="button" onClick={onRetry}>
            Retry preparation
          </button>
        </div>
      )}
      {status !== "valid" && alternative}
    </SetupPage>
  );
}
