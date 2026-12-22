import { invoke } from "@tauri-apps/api/core";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { localStore } from "../../shared/browser-storage";
import { CopilotKitAccount } from "./CopilotKitAccount";
import { NativePartProgress } from "./NativePartProgress";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { SetupPage } from "./SetupPage";
import { StatusLine } from "./SetupProgress";

type LicenseStatus = "preparing" | "missing" | "valid" | "expired";
const STATUS = "native_operator_license_status";
/** How often the step looks again while the installation is still being prepared. */
const PREPARING_POLL_MS = 2000;
/** As long as the operator license screen waits for a status read. */
const STATUS_WAIT_MS = 10_000;
/** Kept in this window's storage once the person chooses their operator's license. */
export const OPERATOR_CHOICE = "openbot.nativeLicense.operator";

function chosenOperatorLicense(): boolean {
  return localStore().getItem(OPERATOR_CHOICE) === "1";
}

function chooseOperatorLicense() {
  localStore().setItem(OPERATOR_CHOICE, "1");
}

/** The person went back to signing in: the step opens on sign-in again from now on. */
function forgetOperatorLicense() {
  localStore().removeItem(OPERATOR_CHOICE);
}

type Seen =
  | { at: "checking" }
  /** A build or shell with no native licence step: Regular's own account step. */
  | { at: "legacy" }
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
    }
  /** The person chose to paste a licence their operator issued. */
  | { at: "operator" };

/**
 * The native Self-Contained account step. It gets the licence the way Regular does: the person signs
 * in to CopilotKit and accepts the evaluation agreement (`CopilotKitAccount`), and Desktop then gets
 * the free 30-day evaluation licence and keeps it in the native licence store
 * (`native_evaluation_license`). Start renews it before it ends.
 *
 * A licence already held passes straight through, as a signed-in Regular account with the agreement
 * accepted does. Pasting a licence an operator issued stays available as a secondary choice
 * (`operatorLicense`). A shell without the native licence step gets Regular's step (`legacy`).
 */
export function NativeEvaluationAccount({
  root,
  preparation,
  failure,
  onRetry,
  onContinue,
  legacy,
  operatorLicense,
}: {
  root: string;
  preparation: "preparing" | "complete" | "failed" | undefined;
  /** Why preparing the installation failed, when it did. */
  failure: Problem | null;
  /** Prepare the installation again. */
  onRetry: () => void;
  onContinue: () => void;
  legacy: ReactNode;
  /** The operator license screen, offering `signInInstead` as its way back to signing in. */
  operatorLicense: (signInInstead: ReactNode) => ReactNode;
}) {
  // Someone who chose their operator's license once is shown it again, as they left this step.
  const [seen, setSeen] = useState<Seen>(() =>
    chosenOperatorLicense() ? { at: "operator" } : { at: "checking" },
  );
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

  useEffect(() => {
    alive.current = true;
    if (chosenOperatorLicense()) return;
    // A read that fails or never answers goes to the operator license screen, which shows the
    // problem with Retry and tells a legacy shell from a native one when it answers.
    const timer = setTimeout(() => {
      if (alive.current)
        setSeen((now) => (now.at === "checking" ? { at: "operator" } : now));
    }, STATUS_WAIT_MS);
    readStatus().then(
      (status) => {
        clearTimeout(timer);
        if (!alive.current) return;
        if (status === null) setSeen({ at: "legacy" });
        else if (status === "valid") go();
        else setSeen({ at: "account" });
      },
      () => {
        clearTimeout(timer);
        if (alive.current) setSeen({ at: "operator" });
      },
    );
    return () => {
      clearTimeout(timer);
      alive.current = false;
    };
  }, [readStatus, go]);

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
  // The choice is kept, so the step opens here again: it is also where it is taken back. Seen in
  // review: once chosen, nothing ever led back to the free evaluation license.
  if (seen.at === "operator")
    return operatorLicense(
      <div className="row">
        <button
          type="button"
          className="quiet"
          onClick={() => {
            forgetOperatorLicense();
            setSeen({ at: "account" });
          }}
        >
          Sign in to CopilotKit instead
        </button>
      </div>,
    );
  if (seen.at === "checking") return null;

  const operatorChoice = (
    <div className="row">
      <button
        type="button"
        className="quiet"
        onClick={() => {
          chooseOperatorLicense();
          setSeen({ at: "operator" });
        }}
      >
        I have an operator-issued license
      </button>
    </div>
  );

  if (seen.at === "account")
    return (
      <main>
        <CopilotKitAccount
          root={root}
          connectsApps={false}
          alternative={operatorChoice}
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
      {seen.at === "failed" && (
        <>
          <InlineFailure problem={seen.problem} />
          <div className="row">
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
          </div>
          {operatorChoice}
        </>
      )}
    </SetupPage>
  );
}
