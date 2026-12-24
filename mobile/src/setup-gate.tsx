/**
 * Finishing setting up, after sign-in: the terms, onboarding and Connect your AI, which a new OpenBot Cloud account
 * has to do before a Bot answers it. Without them, a person who signed up on the phone sent a message and nothing
 * came back. The root layout asks (`useSetupGate`) and draws the step over the app (`SetupGate`), as it draws Update
 * OpenBot: nothing behind it is shown failing, and once the server says there is nothing left, the app is theirs.
 *
 * What decides the step is src/setup.ts, from the server's own answers. An OpenBot older than a question is read as
 * nothing to do there, so it never holds anybody out.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { OnboardingFlow } from "./onboarding/flow";
import { TermsStep } from "./onboarding/terms";
import {
  askAgainAfter,
  needsOnboarding,
  nextSetupStep,
  type SetupFacts,
  type SetupStep,
} from "./setup";
import { readSetupFacts } from "./setup-api";

/** How long the first answer may hold the app before it opens anyway: a slow network decides nothing. */
const CHECK_WAIT_MS = 8_000;

export type SetupGateState = {
  signedIn: boolean;
  /** The server's answers, once in. Null while the first check for this person is on its way. */
  facts: SetupFacts | null;
  /** The step the person has to take, or null when there is none (or no answer yet). */
  step: SetupStep | null;
  /** Whether the launch cover may lift: signed out, answered, or waited for long enough. */
  settled: boolean;
  /** Ask again. Resolves once the answer is in. */
  check: () => Promise<void>;
};

/**
 * Asked as soon as somebody is signed in, again each time the app comes back to the front (a step finished in OpenBot
 * on the computer shows up), and after each step here. A new person starts from nothing.
 */
export function useSetupGate(
  signedIn: boolean,
  person: string | undefined,
): SetupGateState {
  const [facts, setFacts] = useState<SetupFacts | null>(null);
  const [waitedOut, setWaitedOut] = useState(false);
  const round = useRef(0);
  const check = useCallback(async () => {
    if (!signedIn) return;
    const mine = ++round.current;
    const answer = await readSetupFacts();
    // Only the latest question's answer counts, and never one asked for somebody else.
    if (mine === round.current) setFacts(answer);
  }, [signedIn]);
  useEffect(() => {
    round.current += 1;
    setFacts(null);
    setWaitedOut(false);
    // A new person (or none) starts from nothing: no answer of somebody else's is kept.
    if (!signedIn || !person) return;
    void check();
    const timer = setTimeout(() => setWaitedOut(true), CHECK_WAIT_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [signedIn, person, check]);
  // Refused as too many: asked again once the server's wait is over, without the person pressing anything.
  useEffect(() => {
    const after = facts ? askAgainAfter(facts) : null;
    if (after === null) return;
    const timer = setTimeout(() => void check(), after);
    return () => clearTimeout(timer);
  }, [facts, check]);
  return {
    signedIn,
    facts,
    step: facts ? nextSetupStep(facts) : null,
    settled: !signedIn || !person || facts !== null || waitedOut,
    check,
  };
}

/** The step, over everything, while there is one. While the first answer is on its way, the page's ground. */
export function SetupGate({ gate }: { gate: SetupGateState }) {
  if (!gate.signedIn) return null;
  if (!gate.facts)
    return gate.settled ? null : (
      <View className="absolute inset-0 bg-background" />
    );
  if (!gate.step) return null;
  const facts = gate.facts;
  const terms = facts.terms.kind === "answered" ? facts.terms.value : null;
  // A new account agrees to the terms on Welcome: one screen, not two. Somebody already onboarded, or terms that
  // can't be read, gets the terms on their own.
  const onWelcome =
    gate.step === "terms" &&
    terms?.current &&
    !terms.accepted &&
    facts.person.kind === "answered" &&
    needsOnboarding(facts.person.value)
      ? terms.current
      : null;
  return (
    <View className="absolute inset-0 bg-background" accessibilityViewIsModal>
      {gate.step === "terms" && !onWelcome ? (
        <TermsStep terms={facts.terms} check={gate.check} />
      ) : (
        // Decided once on arrival, from the answers then: a new step is a new flow. Agreeing to the terms on
        // Welcome is not a new step, so the flow carries on through it.
        <OnboardingFlow
          key={
            onWelcome || gate.step === "onboarding" ? "onboarding" : gate.step
          }
          facts={facts}
          terms={onWelcome}
          onDone={gate.check}
        />
      )}
    </View>
  );
}
