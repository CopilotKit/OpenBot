import { invoke } from "@tauri-apps/api/core";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { SetupPage } from "./SetupPage";

type Status = { status: "preparing" | "missing" | "valid" | "expired" };
const STATUS = "native_operator_license_status";
const STATUS_WAIT_MS = 10_000;
const STATUS_TIMEOUT = "OpenBot did not hear back from the local installation.";

export function NativeOperatorLicense({
  preparation,
  failure,
  onRetry,
  onContinue,
  children,
}: {
  preparation: "preparing" | "complete" | "failed" | undefined;
  failure: Problem | null;
  onRetry: () => void;
  onContinue: () => void;
  children: ReactNode;
}) {
  const [license, setLicense] = useState<Status | null>();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // Stops the status read in flight, so only the latest read's answer counts. Says whether that
  // read had not answered yet.
  const cancelRead = useRef<() => boolean>(() => false);
  // Counts successful imports. A status read that started before the latest one is out of date.
  const imports = useRef(0);
  // The problem on screen came from the status read, so reading again can clear it.
  const [readProblem, setReadProblem] = useState(false);

  // Read on arrival, when preparation changes, and on each Retry.
  const readStatus = useCallback(() => {
    cancelRead.current();
    let ignore = false;
    let answered = false;
    const started = imports.current;
    const stale = () => ignore || started !== imports.current;
    // A shell that never answers must not leave the window blank.
    const timer = setTimeout(() => {
      if (stale()) return;
      setProblem({ said: STATUS_TIMEOUT });
      setReadProblem(true);
    }, STATUS_WAIT_MS);
    invoke<Status | null>(STATUS).then(
      (answer) => {
        answered = true;
        if (stale()) return;
        clearTimeout(timer);
        setLicense(answer ?? null);
        const unverified =
          answer?.status === "preparing" && preparation === "complete";
        // A good answer replaces any problem from an earlier read.
        setProblem(
          unverified
            ? {
                said: "OpenBot could not verify the prepared native installation.",
              }
            : null,
        );
        setReadProblem(unverified);
      },
      (error: unknown) => {
        answered = true;
        if (stale()) return;
        clearTimeout(timer);
        if (String(error).toLowerCase() === `command ${STATUS} not found`) {
          setLicense(null);
        } else {
          setProblem(asProblem(error));
          setReadProblem(true);
        }
      },
    );
    cancelRead.current = () => {
      const stopped = !ignore && !answered;
      ignore = true;
      clearTimeout(timer);
      return stopped;
    };
  }, [preparation]);

  useEffect(() => {
    readStatus();
    return () => {
      cancelRead.current();
    };
  }, [readStatus]);

  if (license === null) return children;
  // Until the shell answers, this may be a legacy build: show nothing rather than the license screen.
  if (license === undefined && !problem) return null;

  async function importLicense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = field.current;
    if (!input?.value || submitting) return;
    const token = input.value;
    input.value = "";
    // The import's answer is newer than any status read still in flight: ignore that read.
    const stoppedRead = cancelRead.current();
    setProblem(null);
    setReadProblem(false);
    setSubmitting(true);
    try {
      const answer = await invoke<Status>("native_operator_license_import", {
        token,
      });
      // Also ignore any status read that started while the import ran.
      imports.current += 1;
      setLicense(answer);
    } catch (error) {
      setProblem(asProblem(error));
      // The status read this import stopped never counted, so offer Retry to read again.
      setReadProblem(stoppedRead);
    } finally {
      setSubmitting(false);
    }
  }

  const readyToImport = Boolean(license && license.status !== "preparing");
  // A status read that failed does not hide a license this screen already verified.
  const verified = license?.status === "valid";
  const shownProblem = readProblem && verified ? null : problem;
  // A status read went wrong, even after an earlier read answered, and preparation's own Retry
  // does not apply.
  const canRetryRead = Boolean(
    shownProblem && readProblem && preparation !== "failed",
  );
  // No answer yet: this may still be a legacy build, so it is not the license screen.
  const unknown = license === undefined;
  return (
    <SetupPage
      heading={unknown ? "Checking this installation" : "Deployment license"}
      lede={
        unknown
          ? "OpenBot could not check this installation yet."
          : "Enter the license your operator issued for this installation."
      }
      footer={
        license?.status === "valid" && (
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
      ) : !problem && preparation !== "failed" ? (
        <p role="status">Preparing the local installation…</p>
      ) : null}
      {license?.status === "valid" && (
        <p role="status">Deployment license verified.</p>
      )}
      {license?.status === "expired" && (
        <p role="status">The saved deployment license has expired.</p>
      )}
      {shownProblem && <InlineFailure problem={shownProblem} />}
      {canRetryRead && (
        <div className="row">
          <button type="button" onClick={readStatus}>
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
    </SetupPage>
  );
}
