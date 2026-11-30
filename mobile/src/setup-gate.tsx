/**
 * Finishing setting up, after sign-in: the terms, onboarding and Connect your AI, which a new OpenBot Cloud account
 * has to do before a Bot answers it. Without them, a person who signed up on the phone sent a message and nothing
 * came back. The root layout asks (`useSetupGate`) and draws the step over the app (`SetupGate`), as it draws Update
 * OpenBot: nothing behind it is shown failing, and once the server says there is nothing left, the app is theirs.
 *
 * What decides the step is src/setup.ts, from the server's own answers. An OpenBot older than a question is read as
 * nothing to do there, so it never holds anybody out.
 */
import { Checkbox } from "heroui-native/checkbox";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, View } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { ApiError, ME, ORGANIZATION_ID } from "./api";
import {
  getApprovalPreferences,
  updateApprovalPreferences,
} from "./api/generated/approvals/approvals";
import type { ServiceTerms } from "./api/generated/model";
import { authClient } from "./auth";
import { BotOrb, ListRow, RowGlyph, Text, Toggle } from "./components";
import { ConnectAi } from "./connect-ai";
import { IconHandStop } from "./icons";
import { unregisterPush } from "./notifications";
import { OnboardingFrame } from "./onboarding/frame";
import { IntroReel } from "./onboarding/intro-reel";
import {
  type Answer,
  needsOnboarding,
  nextSetupStep,
  type OnboardingStepId,
  onboardingSteps,
  resumeStep,
  type SetupFacts,
  type SetupStep,
  STEP_NUMBER,
} from "./setup";
import {
  agreeToTerms,
  finishOnboarding,
  keepOnboardingStep,
  readSetupFacts,
  saveName,
} from "./setup-api";
import { useAction } from "./use-action";
import { useLoad } from "./use-load";
import { webLink } from "./web-link";

/** How long "All set" shows before the app opens, as the web app's finish. Shorter with less motion. */
const FINISH_MS = 1200;
const FINISH_REDUCED_MS = 150;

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
  const email =
    gate.facts.person.kind === "answered"
      ? gate.facts.person.value.email
      : undefined;
  return (
    <View className="absolute inset-0 bg-background" accessibilityViewIsModal>
      {gate.step === "terms" ? (
        <TermsStep terms={gate.facts.terms} check={gate.check} />
      ) : (
        // Decided once on arrival, from the answers then: a new step is a new flow.
        <OnboardingFlow
          key={gate.step}
          facts={gate.facts}
          email={email}
          onDone={gate.check}
        />
      )}
    </View>
  );
}

/** Sign out, from a step: the way out that isn't a skip. */
function useSignOut() {
  const [busy, setBusy] = useState(false);
  const signOut = () => {
    setBusy(true);
    void (async () => {
      await unregisterPush().catch(() => {});
      await authClient.signOut().catch(() => {});
      setBusy(false);
    })();
  };
  return { busy, signOut };
}

/**
 * The terms, before anything else (OpenBot Cloud), as the web app's page: read them, tick that you agree, Continue,
 * or sign out. Each name opens its terms in the browser. The agreement is for the version read, so terms that change
 * while the screen is open show unticked, with the server's sentence.
 */
function TermsStep({
  terms,
  check,
}: {
  terms: Answer<ServiceTerms>;
  check: () => Promise<void>;
}) {
  const [agreedTo, setAgreedTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const out = useSignOut();
  const answered = terms.kind === "answered" ? terms.value : null;
  const current = answered?.current ?? null;
  const checked = current !== null && agreedTo === current.version;
  // Somebody who agreed to an earlier version is told what changed, not welcomed again.
  const changed = Boolean(answered?.accepted);

  async function retry() {
    setBusy(true);
    await check();
    setBusy(false);
  }

  async function agree() {
    if (!current) return;
    setBusy(true);
    setError("");
    try {
      await agreeToTerms(current.version);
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

  const open = (address: string) => {
    const link = webLink(address);
    if (link) void Linking.openURL(link.href).catch(() => {});
  };
  const toggle = (next: boolean) => {
    if (!current) return;
    setError("");
    setAgreedTo(next ? current.version : null);
  };

  return (
    <OnboardingFrame
      stepKey="terms"
      at={0}
      of={1}
      title={changed ? "The terms have changed" : "Agree to the terms"}
      body={[
        changed
          ? "Read the new version and agree to it to keep using OpenBot."
          : "Read the terms for using OpenBot, then agree to them to continue.",
      ]}
      picture={<IntroReel />}
      notice={
        error ||
        (terms.kind === "failed"
          ? terms.status === 503
            ? terms.message
            : "Couldn't load the terms. Try again to continue."
          : "")
      }
      primary={
        current
          ? {
              label: "Continue",
              disabled: !checked || busy,
              onPress: () => void agree(),
            }
          : { label: "Try again", disabled: busy, onPress: () => void retry() }
      }
      secondary={{
        label: out.busy ? "Signing out…" : "Sign out",
        disabled: out.busy,
        onPress: out.signOut,
      }}
    >
      {current ? (
        <View className="flex-row items-start gap-3 rounded-xl border border-border p-4">
          <Checkbox
            isSelected={checked}
            isDisabled={busy}
            onSelectedChange={toggle}
            accessibilityLabel="I agree to the Terms of Service and Acceptable Use Policy"
          />
          <Text className="flex-1" onPress={() => toggle(!checked)}>
            {"I agree to the "}
            <Text
              className="underline"
              accessibilityRole="link"
              onPress={() => open(current.termsOfServiceUrl)}
            >
              Terms of Service
            </Text>
            {" and "}
            <Text
              className="underline"
              accessibilityRole="link"
              onPress={() => open(current.acceptableUseUrl)}
            >
              Acceptable Use Policy
            </Text>
          </Text>
        </View>
      ) : null}
    </OnboardingFrame>
  );
}

/** What Bots always ask before, as the web app says it under "Choose when Bots ask". */
const ALWAYS_ASKS_SHORT =
  "Bots ask before they delete, send, share, post, or pay in your apps or on websites.";

/**
 * Extra vigilant, as the web app's switch on Welcome: a Bot asks before every change, not only the ones that can't
 * be taken back. Saved the moment it is switched.
 */
function AskFirstSwitch() {
  const load = useCallback(
    () => getApprovalPreferences(ORGANIZATION_ID, ME),
    [],
  );
  const preferences = useLoad(load);
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const value = on ?? preferences.data?.enabled ?? false;
  const change = (next: boolean) => {
    setOn(next);
    setError("");
    void updateApprovalPreferences(ORGANIZATION_ID, ME, {
      enabled: next,
    }).catch(() => {
      setOn(!next);
      setError(
        "Couldn't change it. Try again, or change it later in Settings.",
      );
    });
  };
  return (
    <View className="gap-2">
      <View className="-mx-4">
        <ListRow
          leading={<RowGlyph icon={IconHandStop} />}
          title="Extra vigilant"
          descriptionLines={0}
          description="Require your approval for every change to your apps, websites, and files, including routine edits and updates."
          trailing={
            <Toggle
              value={value}
              onValueChange={change}
              disabled={!preferences.data}
              label="Extra vigilant"
            />
          }
        />
      </View>
      {error || (preferences.error && !preferences.data) ? (
        <Text tone={error ? "danger" : "muted"} className="text-sm">
          {error ||
            "Couldn't load this setting. You can change it later in Settings."}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Onboarding, the web app's (app/src/routes/_authed/onboarding.tsx) at a phone's width: Welcome, Connect your AI where
 * one is needed, and the person's name where it isn't known. OpenBot for Business is for somebody trying OpenBot on
 * their own computer, so it is never here. The steps are decided once, on arrival: connecting an AI or saving a name
 * doesn't drop the step from under the person. The last step's button finishes onboarding (completeOnboarding),
 * says "All set", and the app opens.
 *
 * Somebody who finished onboarding and only has their AI to connect gets that one step, and its button opens the app.
 */
function OnboardingFlow({
  facts,
  email,
  onDone,
}: {
  facts: SetupFacts;
  email?: string;
  onDone: () => Promise<void>;
}) {
  const person = facts.person.kind === "answered" ? facts.person.value : null;
  const personal = facts.ai.kind === "answered" ? facts.ai.value : null;
  const [ids] = useState<OnboardingStepId[]>(() => {
    const steps = onboardingSteps(person, personal);
    return steps.length > 0 ? steps : ["welcome"];
  });
  const [onboarded] = useState(() => !person || !needsOnboarding(person));
  const [aiConnected, setAiConnected] = useState(() =>
    personal ? personal.uses !== "none" : false,
  );
  const [current, setCurrent] = useState<OnboardingStepId>(
    () =>
      resumeStep(ids, person?.onboarding?.step, aiConnected) ??
      ids[0] ??
      "welcome",
  );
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
    if (onboarded || kept.current === STEP_NUMBER[current]) return;
    kept.current = STEP_NUMBER[current];
    // A place that isn't kept is tried again on the next move; the person is where they meant to be.
    void keepOnboardingStep(STEP_NUMBER[current]).catch(() => {
      kept.current = undefined;
    });
  }, [current, onboarded]);

  const at = ids.indexOf(current);
  const last = at === ids.length - 1;

  async function finish() {
    if (current === "name") await saveName(name.trim());
    if (!onboarded) await finishOnboarding();
    // "All set" for a moment, then the page fades and the app is theirs.
    setDone(true);
    await new Promise((resolve) =>
      setTimeout(resolve, reduced ? FINISH_REDUCED_MS : FINISH_MS),
    );
    await new Promise<void>((resolve) => {
      shown.value = withTiming(0, { duration: 300 }, () => runOnJS(resolve)());
    });
    await onDone();
  }

  const go = (next: OnboardingStepId | undefined, ahead: boolean) => {
    if (!next) return;
    setForward(ahead);
    setCurrent(next);
  };
  const primaryDisabled =
    busy ||
    (current === "ai" && !aiConnected) ||
    (current === "name" && !name.trim());
  const primary = {
    label: done
      ? "All set"
      : action.busy === "finish"
        ? "Saving…"
        : last
          ? "Get started"
          : "Continue",
    done,
    disabled: primaryDisabled,
    onPress: () => {
      if (last) void action.run("finish", finish);
      else go(ids[at + 1], true);
    },
  };
  const frame = {
    stepKey: current,
    forward,
    at,
    of: ids.length,
    onBack: at > 0 && !busy ? () => go(ids[at - 1], false) : undefined,
    notice: action.error
      ? current === "name"
        ? action.error
        : "Couldn't finish setting up. Try again."
      : undefined,
    primary,
  };

  let step: React.ReactNode;
  if (current === "ai")
    step = (
      <OnboardingFrame
        {...frame}
        title="Connect your AI"
        body={[
          "Bots need an AI model to work. Connect one or more by signing in or with an API key. They're personal to you and never shared with your organization.",
          "You can add more or change them anytime in Settings.",
        ]}
      >
        <View className="gap-6">
          <ConnectAi framed onConnectedChange={setAiConnected} />
          {/* Who is signed in, and the way out, under the choices, as the web app's at a phone's width. */}
          <View className="flex-row items-center justify-between gap-3">
            <Text tone="muted" numberOfLines={1} className="flex-1 text-sm">
              {email ? `Signed in as ${email}` : ""}
            </Text>
            <Text
              accessibilityRole="button"
              className="font-medium text-sm"
              onPress={out.busy ? undefined : out.signOut}
            >
              {out.busy ? "Signing out…" : "Sign out"}
            </Text>
          </View>
        </View>
      </OnboardingFrame>
    );
  else if (current === "name")
    step = (
      <OnboardingFrame
        {...frame}
        title="What should we call you?"
        body={["You can change your name later in Settings."]}
        pictureFirst
        picture={
          <BotOrb
            seed="openbot"
            name="OpenBot"
            size={128}
            state={done ? "idle" : "working"}
          />
        }
      >
        <TextField>
          <Label>Name</Label>
          <Input
            value={name}
            onChangeText={(next) => {
              action.setError("");
              setName(next);
            }}
            autoComplete="name"
            textContentType="name"
            maxLength={100}
            editable={!busy}
            returnKeyType="done"
            onSubmitEditing={() => {
              if (!primaryDisabled) primary.onPress();
            }}
          />
        </TextField>
      </OnboardingFrame>
    );
  else
    step = (
      <OnboardingFrame
        {...frame}
        title="Welcome to OpenBot"
        body={[
          "Give work to Bots in plain words. They tell you when it's done.",
        ]}
        footnote="You can change this anytime in Settings."
        picture={<IntroReel />}
      >
        <View className="gap-3">
          <View className="gap-1">
            <Text accessibilityRole="header" className="font-semibold text-lg">
              Choose when Bots ask
            </Text>
            <Text tone="muted">{ALWAYS_ASKS_SHORT}</Text>
          </View>
          <AskFirstSwitch />
        </View>
      </OnboardingFrame>
    );
  return <Animated.View style={[{ flex: 1 }, fading]}>{step}</Animated.View>;
}
