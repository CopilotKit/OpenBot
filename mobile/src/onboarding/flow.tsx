/**
 * Onboarding, the web app's steps (app/src/routes/_authed/onboarding.tsx) on the phone: Welcome, Connect your AI
 * where one is needed, and the person's name where it isn't known. OpenBot for Business is for somebody trying
 * OpenBot on their own computer, so it is never here. The steps are decided once, on arrival: connecting an AI or
 * saving a name doesn't drop the step from under the person. The last step's button finishes onboarding
 * (completeOnboarding), says "All set", and the app opens.
 *
 * A new OpenBot Cloud account agrees to the terms on Welcome: the terms are its fine print and its button agrees
 * and goes on (`terms`). Somebody already onboarded whose terms changed gets the terms on their own (./terms.tsx).
 * Somebody who finished onboarding and only has their AI to connect gets that one step.
 *
 * A step is one entry in `steps` below: its words, what it asks for, whether it can go on, what Continue saves
 * (`submit`) and what a failure says. The page around it (./frame.tsx), the order, Back, Sign out, the place kept
 * on the server and the finish are the same for every step. A new step is a new entry here and its id in
 * src/setup.ts (`OnboardingStepId`, `STEP_NUMBER`, `onboardingSteps`), whose numbers the web app shares.
 */
import { Input } from "heroui-native/input";
import { TextField } from "heroui-native/text-field";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import type { ServiceTermsVersion } from "../api/generated/model";
import { BotOrb, Text } from "../components";
import { ConnectAi } from "../connect-ai";
import {
  needsOnboarding,
  type OnboardingStepId,
  onboardingSteps,
  resumeStep,
  type SetupFacts,
  STEP_NUMBER,
} from "../setup";
import {
  agreeToTerms,
  finishOnboarding,
  keepOnboardingStep,
  saveName,
} from "../setup-api";
import { useAction } from "../use-action";
import { webLink } from "../web-link";
import { OnboardingFrame } from "./frame";
import { useSignOut } from "./sign-out";

/** How long "All set" shows before the app opens, as the web app's finish. Shorter with less motion. */
const FINISH_MS = 1200;
const FINISH_REDUCED_MS = 150;

/** The terms, as fine print: each name opens them in the browser. */
export function TermsLine({ terms }: { terms: ServiceTermsVersion }) {
  const open = (address: string) => {
    const link = webLink(address);
    if (link) void Linking.openURL(link.href).catch(() => {});
  };
  return (
    <Text tone="muted" className="text-center text-sm leading-5">
      {"By continuing, you agree to the "}
      <Text
        accessibilityRole="link"
        className="text-foreground text-sm underline"
        onPress={() => open(terms.termsOfServiceUrl)}
      >
        Terms of Service
      </Text>
      {" and the "}
      <Text
        accessibilityRole="link"
        className="text-foreground text-sm underline"
        onPress={() => open(terms.acceptableUseUrl)}
      >
        Acceptable Use Policy
      </Text>
      .
    </Text>
  );
}

/** What a step shows, whether its button can go on, and what pressing it saves. */
type Step = {
  title: string;
  body?: string;
  hero?: ReactNode;
  content?: ReactNode;
  footnote?: ReactNode;
  ready: boolean;
  /** Saved when Continue is pressed, before the next step or the finish. */
  submit?: () => Promise<void>;
  /** What the step says when that fails. Else the server's own sentence. */
  failure?: string;
};

export function OnboardingFlow({
  facts,
  terms,
  onDone,
}: {
  facts: SetupFacts;
  /** Terms a new account agrees to on Welcome. */
  terms?: ServiceTermsVersion | null;
  onDone: () => Promise<void>;
}) {
  const person = facts.person.kind === "answered" ? facts.person.value : null;
  const personal = facts.ai.kind === "answered" ? facts.ai.value : null;
  const [ids] = useState<OnboardingStepId[]>(() => {
    const steps = onboardingSteps(person, personal);
    return steps.length > 0 ? steps : ["welcome"];
  });
  const [onboarded] = useState(() => !person || !needsOnboarding(person));
  // A provider's page is open on Connect your AI: its own button is the one to press, and Continue waits.
  const [choosing, setChoosing] = useState(false);
  const [aiConnected, setAiConnected] = useState(() =>
    personal ? personal.uses !== "none" : false,
  );
  // Terms to agree to start the person on Welcome, where they are agreed to.
  const [current, setCurrent] = useState<OnboardingStepId>(() =>
    terms
      ? (ids[0] ?? "welcome")
      : (resumeStep(ids, person?.onboarding?.step, aiConnected) ??
        ids[0] ??
        "welcome"),
  );
  const [agreed, setAgreed] = useState(false);
  const [forward, setForward] = useState(true);
  const [name, setName] = useState(() =>
    person && person.needsName !== true ? (person.name ?? "") : "",
  );
  const [done, setDone] = useState(false);
  const action = useAction();
  const out = useSignOut();
  const busy = action.busy !== "" || done;
  const reduced = useReducedMotion();
  const shown = useSharedValue(1);
  const fading = useAnimatedStyle(() => ({ opacity: shown.value }));

  // The person's place, kept wherever they go, so they pick up there on the phone or on the web.
  const kept = useRef(person?.onboarding?.step);
  useEffect(() => {
    // Nothing is kept before the terms are agreed to: OpenBot takes nothing else until then.
    if (onboarded || (terms && !agreed)) return;
    if (kept.current === STEP_NUMBER[current]) return;
    kept.current = STEP_NUMBER[current];
    // A place that isn't kept is tried again on the next move; the person is where they meant to be.
    void keepOnboardingStep(STEP_NUMBER[current]).catch(() => {
      kept.current = undefined;
    });
  }, [current, onboarded, terms, agreed]);

  const at = ids.indexOf(current);
  const last = at === ids.length - 1;

  const steps: Record<OnboardingStepId, Step> = {
    welcome: {
      title: "Welcome to OpenBot",
      body: "Give work to Bots in plain words.",
      // OpenBot's own orb, not a Bot the person has: no record, so no saved finish.
      hero: (
        <BotOrb
          seed="openbot"
          finish={null}
          name="OpenBot"
          size={96}
          state="working"
        />
      ),
      footnote: terms && !agreed ? <TermsLine terms={terms} /> : undefined,
      ready: true,
      submit:
        terms && !agreed
          ? async () => {
              await agreeToTerms(terms.version);
              setAgreed(true);
            }
          : undefined,
      failure: "Couldn't save that you agreed. Try again.",
    },
    ai: {
      title: "Connect your AI",
      body: "Bots need an AI to work.",
      content: (
        <ConnectAi
          framed
          onConnectedChange={setAiConnected}
          onChoosingChange={setChoosing}
        />
      ),
      ready: aiConnected && !choosing,
    },
    name: {
      title: "What should we call you?",
      content: (
        <TextField>
          <Input
            value={name}
            onChangeText={(next) => {
              action.setError("");
              setName(next);
            }}
            placeholder="Your name"
            accessibilityLabel="Name"
            autoComplete="name"
            textContentType="name"
            autoFocus
            maxLength={100}
            editable={!busy}
            returnKeyType="done"
            onSubmitEditing={() => {
              if (name.trim() && !busy) goOn();
            }}
          />
        </TextField>
      ),
      ready: Boolean(name.trim()),
      submit: () => saveName(name.trim()),
    },
  };
  const step = steps[current];

  async function finish() {
    if (!onboarded) await finishOnboarding();
    // "All set" for a moment, then the page fades and the app is theirs.
    setDone(true);
    await new Promise((resolve) =>
      setTimeout(resolve, reduced ? FINISH_REDUCED_MS : FINISH_MS),
    );
    await new Promise<void>((resolve) => {
      shown.value = withTiming(0, { duration: 250 }, () => runOnJS(resolve)());
    });
    await onDone();
  }

  const go = (next: OnboardingStepId | undefined, ahead: boolean) => {
    if (!next) return;
    setForward(ahead);
    setCurrent(next);
  };
  function goOn() {
    void action.run(current, async () => {
      await step.submit?.();
      if (last) await finish();
      else go(ids[at + 1], true);
    });
  }

  return (
    <Animated.View style={[{ flex: 1 }, fading]}>
      <OnboardingFrame
        stepKey={current}
        forward={forward}
        at={at}
        of={ids.length}
        onBack={at > 0 && !busy ? () => go(ids[at - 1], false) : undefined}
        exit={
          done
            ? undefined
            : { label: out.label, onPress: out.signOut, disabled: out.busy }
        }
        hero={step.hero}
        title={step.title}
        body={step.body}
        footnote={step.footnote}
        notice={action.error ? (step.failure ?? action.error) : undefined}
        primary={{
          label: done
            ? "All set"
            : action.busy
              ? "Saving…"
              : step.footnote
                ? "Agree and continue"
                : last
                  ? "Get started"
                  : "Continue",
          done,
          disabled: busy || !step.ready,
          onPress: goOn,
        }}
      >
        {step.content}
      </OnboardingFrame>
    </Animated.View>
  );
}
