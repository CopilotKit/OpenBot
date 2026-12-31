/**
 * The terms on their own, for somebody already onboarded (OpenBot Cloud): terms that changed, or that they never
 * agreed to. A new account agrees to them on Welcome instead (./flow.tsx). One sentence names them, each name opening
 * them in the browser, and one button agrees and goes on. The agreement is for the version shown, so terms that
 * change while the screen is open are shown again, with the server's sentence.
 */
import { useState } from "react";
import { ApiError } from "../api";
import type { ServiceTerms } from "../api/generated/model";
import { BotOrb } from "../components";
import type { Answer } from "../setup";
import { agreeToTerms } from "../setup-api";
import { TermsLine } from "./flow";
import { OnboardingFrame } from "./frame";
import { useSignOut } from "./sign-out";

export function TermsStep({
  terms,
  check,
}: {
  terms: Answer<ServiceTerms>;
  check: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const out = useSignOut();
  const answered = terms.kind === "answered" ? terms.value : null;
  const current = answered?.current ?? null;
  // Somebody who agreed to an earlier version is told what changed, not welcomed again.
  const changed = Boolean(answered?.accepted);

  async function agree() {
    setBusy(true);
    setError("");
    try {
      if (current) await agreeToTerms(current.version);
      await check();
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        failure.code === "SERVICE_TERMS_CHANGED"
      ) {
        setError(failure.message);
        await check();
      } else setError("Couldn't save that you agreed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <OnboardingFrame
      stepKey="terms"
      at={0}
      of={1}
      exit={{ label: out.label, onPress: out.signOut, disabled: out.busy }}
      // OpenBot's own orb, not a Bot the person has: no record, so no saved finish.
      hero={<BotOrb seed="openbot" finish={null} name="OpenBot" size={96} />}
      title={changed ? "The terms have changed" : "Agree to the terms"}
      notice={
        error ||
        (terms.kind === "failed"
          ? // The server's own sentence when it is down or asked the phone to wait: Try again now would only be refused.
            terms.status === 503 || terms.status === 429
            ? terms.message
            : "Couldn't load the terms. Try again to continue."
          : "")
      }
      footnote={current ? <TermsLine terms={current} /> : undefined}
      primary={{
        label: current ? "Agree and continue" : "Try again",
        disabled: busy,
        onPress: () => void agree(),
      }}
    />
  );
}
