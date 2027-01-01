import { invoke } from "@tauri-apps/api/core";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { CopilotKitAccount } from "./CopilotKitAccount";
import { EarlierVersion } from "./EarlierVersion";
import { NativePartProgress } from "./NativePartProgress";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { SetupPage } from "./SetupPage";
import { StatusLine } from "./SetupProgress";

type LicenseStatus = "preparing" | "missing" | "valid" | "expired";
const STATUS = "native_operator_license_status";
/** How often the step looks again while the installation is still being prepared. */
const PREPARING_POLL_MS = 2000;
/** How long the step waits for a status read before it offers Try again. */
const STATUS_WAIT_MS = 10_000;

type Seen =
  | { at: "checking" }
  /** A build or shell with no native licence step: Regular's own account step. */
  | { at: "legacy" }
  /** The held licence could not be read: Try again reads it again. */
  | { at: "unread"; problem: Problem }
  /** Sign in and accept the agreement, as Regular's account step does. */
  | { at: "account" }
  /** Signed in and agreed: getting the evaluation licence from CopilotKit. */
  | { at: "issuing"; accepted: string | null }
  | {
      at: "failed";
      accepted: string | null;
      problem: Problem;
      /** Preparing the installation failed, not the licence: Try again prepares it again. */
      preparation?: boolean;
    };

/**
 * The native Self-Contained account step. It gets the licence the way Regular does: the person signs
 * in to CopilotKit and accepts the evaluation agreement (`CopilotKitAccount`), and Desktop then gets
 * the free 30-day evaluation licence and keeps it in the native licence store
 * (`native_evaluation_license`). Start renews it before it ends.
 *
 * A licence already held passes straight through, as a signed-in Regular account with the agreement
 * accepted does. A shell without the native licence step gets Regular's step (`legacy`).
 */
export function NativeEvaluationAccount({
  root,
  preparation,
  failure,
  onRetry,
  onContinue,
  legacy,
}: {
  root: string;
  preparation: "preparing" | "complete" | "failed" | undefined;
  /** Why preparing the installation failed, when it did. */
  failure: Problem | null;
  /** Prepare the installation again. */
  onRetry: () => void;
  onContinue: () => void;
  legacy: ReactNode;
}) {
  const [seen, setSeen] = useState<Seen>({ at: "checking" });
  const preparationNow = useRef(preparation);
  preparationNow.current = preparation;
  const failureNow = useRef(failure);
  failureNow.current = failure;
  const alive = useRef(true);
  const issuing = useRef(false);
  const continued = useRef(false);
  // The setup window hands a new `onContinue` on each render: the latest is the one called.
  const continueNow = useRef(onContinue);
  continueNow.current = onContinue;
  const go = useCallback(() => {
    if (continued.current) return;
    continued.current = true;
    continueNow.current();
  }, []);

  const readStatus = useCallback(async (): Promise<LicenseStatus | null> => {
    try {
      const answer = await invoke<{ status: LicenseStatus } | null>(STATUS);
      return answer?.status ?? null;
    } catch (error) {
      if (String(error).toLowerCase() === `command ${STATUS} not found`)
        return null;
      throw error;
    }
  }, []);

  /** Each check, numbered: only the latest one's answer or failure counts. */
  const latestCheck = useRef(0);

  /** Read the held licence and open the step it calls for. */
  const check = useCallback(() => {
    const thisCheck = ++latestCheck.current;
    const current = () => alive.current && latestCheck.current === thisCheck;
    setSeen({ at: "checking" });
    // A read that never answers offers Try again; a late answer still counts, until Try again
    // starts another read. A read Try again replaced never changes the step, answer or failure.
    const timer = setTimeout(() => {
      if (current())
        setSeen((now) =>
          now.at === "checking"
            ? {
                at: "unread",
                problem: {
                  said: "OpenBot did not hear back from the local installation.",
                },
              }
            : now,
        );
    }, STATUS_WAIT_MS);
    readStatus().then(
      (status) => {
        clearTimeout(timer);
        if (!current()) return;
        if (status === null) setSeen({ at: "legacy" });
        else if (status === "valid") go();
        else setSeen({ at: "account" });
      },
      (error) => {
        clearTimeout(timer);
        if (current()) setSeen({ at: "unread", problem: asProblem(error) });
      },
    );
    return timer;
  }, [readStatus, go]);

  useEffect(() => {
    alive.current = true;
    const timer = check();
    return () => {
      clearTimeout(timer);
      alive.current = false;
    };
  }, [check]);

  /** Signed in and agreed: once the installation is prepared, get the licence and import it. */
  const issue = useCallback(
    async (accepted: string | null) => {
      // One request at a time: the account step can finish more than once as it settles.
      if (issuing.current) return;
      issuing.current = true;
      setSeen({ at: "issuing", accepted });
      try {
        // The licence goes into the prepared installation's store: wait for preparation.
        while ((await readStatus()) === "preparing") {
          if (!alive.current) return;
          if (preparationNow.current === "failed") {
            setSeen({
              at: "failed",
              accepted,
              problem: failureNow.current ?? {
                said: "OpenBot could not prepare this computer.",
              },
              preparation: true,
            });
            return;
          }
          await new Promise((done) => setTimeout(done, PREPARING_POLL_MS));
        }
        const answer = await invoke<{ status: LicenseStatus }>(
          "native_evaluation_license",
          { attempt: crypto.randomUUID(), acceptedEulaVersion: accepted },
        );
        if (!alive.current) return;
        if (answer.status === "valid") go();
        else
          setSeen({
            at: "failed",
            accepted,
            problem: { said: "The evaluation license could not be verified." },
          });
      } catch (error) {
        if (alive.current)
          setSeen({ at: "failed", accepted, problem: asProblem(error) });
      } finally {
        issuing.current = false;
      }
    },
    [readStatus, go],
  );

  if (seen.at === "legacy") return legacy;
  if (seen.at === "checking") return null;

  if (seen.at === "account")
    return (
      <main>
        <CopilotKitAccount
          root={root}
          onDone={(accepted) => void issue(accepted)}
        />
      </main>
    );

  return (
    <SetupPage heading="Your OpenBot license">
      {seen.at === "issuing" &&
        (preparation === "preparing" ? (
          <NativePartProgress waiting="You’re signed in. Getting OpenBot ready on this computer…" />
        ) : (
          <StatusLine>Getting your free license key…</StatusLine>
        ))}
      {seen.at === "unread" && (
        <>
          <InlineFailure problem={seen.problem} />
          <EarlierVersion helps={preparation === "failed"}>
            <button
              type="button"
              onClick={() => {
                if (preparationNow.current === "failed") onRetry();
                check();
              }}
            >
              Try again
            </button>
          </EarlierVersion>
        </>
      )}
      {seen.at === "failed" && (
        <>
          <InlineFailure problem={seen.problem} />
          <EarlierVersion helps={seen.preparation === true}>
            <button
              type="button"
              onClick={() => {
                if (seen.preparation) onRetry();
                void issue(seen.accepted);
              }}
            >
              Try again
            </button>
            <button
              type="button"
              className="quiet"
              onClick={() => setSeen({ at: "account" })}
            >
              Sign in again
            </button>
          </EarlierVersion>
        </>
      )}
    </SetupPage>
  );
}
