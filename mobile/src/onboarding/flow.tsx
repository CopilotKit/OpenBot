/**
 * Onboarding, the web app's steps (app/src/routes/_authed/onboarding.tsx) on the phone: Welcome, Connect your AI
 * where one is needed, and the person's name where it isn't known. OpenBot for Business is for somebody trying
 * OpenBot on their own computer, so it is never here. The steps are decided once, on arrival: connecting an AI or
 * saving a name doesn't drop the step from under the person. The last step's button finishes onboarding
 * (completeOnboarding), says "All set", and the app opens.
 *
 * Somebody who finished onboarding and only has their AI to connect gets that one step, and its button opens the app.
 *
 * A step is one entry in `STEPS` below: its words, its picture, what it asks for, and whether it can go on. The page
 * around it (./frame.tsx), the order, Back, the place kept on the server and the finish are the same for every step,
 * so a new step is a new entry and its number in src/setup.ts.
 */
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { ME, ORGANIZATION_ID } from "../api";
import {
  getApprovalPreferences,
  updateApprovalPreferences,
} from "../api/generated/approvals/approvals";
import { BotOrb, Row, Rows, Text, Toggle } from "../components";
import { ConnectAi } from "../connect-ai";
import {
  needsOnboarding,
  type OnboardingStepId,
  onboardingSteps,
  resumeStep,
  type SetupFacts,
  STEP_NUMBER,
} from "../setup";
import { finishOnboarding, keepOnboardingStep, saveName } from "../setup-api";
import { useAction } from "../use-action";
import { useLoad } from "../use-load";
import { OnboardingFrame } from "./frame";
import { useSignOut } from "./sign-out";

/** How long "All set" shows before the app opens, as the web app's finish. Shorter with less motion. */
const FINISH_MS = 1200;
const FINISH_REDUCED_MS = 150;

/** What Bots always ask before, as the web app says it under "Choose when Bots ask". */
const ALWAYS_ASKS_SHORT =
  "Bots ask before they delete, send, share, post, or pay in your apps or on websites.";

/** Where a group of rows is explained, under it, as a phone's settings explain one. */
function GroupNote({ children }: { children: string }) {
  return (
    <Text tone="muted" className="px-3 pt-2 text-[13px] leading-[18px]">
      {children}
    </Text>
  );
}

/**
 * Extra vigilant, as the web app's switch on Welcome: a Bot asks before every change, not only the ones that can't
 * be taken back. Saved the moment it is switched, and put back if OpenBot refuses.
 */
function AskFirst() {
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
    <View>
      <Text tone="muted" className="px-3 pb-2 font-medium text-[13px]">
        Choose when Bots ask
      </Text>
      <Rows iconless>
        <Row
          title="Extra vigilant"
          description="Ask before every change, even routine edits."
          trailing={
            <Toggle
              value={value}
              onValueChange={change}
              disabled={!preferences.data}
              label="Extra vigilant"
            />
          }
        />
      </Rows>
      <GroupNote>
        {error ||
          (preferences.error && !preferences.data
            ? "Couldn't load this setting. You can change it later in Settings."
            : `${ALWAYS_ASKS_SHORT} You can change this anytime in Settings.`)}
      </GroupNote>
    </View>
  );
}

/** What a step shows, and whether its button can go on. */
type Step = {
  title: string;
  body: string;
  hero?: ReactNode;
  content: ReactNode;
  ready: boolean;
};

export function OnboardingFlow({
  facts,
  onDone,
}: {
  facts: SetupFacts;
  onDone: () => Promise<void>;
}) {
  const person = facts.person.kind === "answered" ? facts.person.value : null;
  const email = person?.email;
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
      shown.value = withTiming(0, { duration: 250 }, () => runOnJS(resolve)());
    });
    await onDone();
  }

  const go = (next: OnboardingStepId | undefined, ahead: boolean) => {
    if (!next) return;
    setForward(ahead);
    setCurrent(next);
  };
  const goOn = () => {
    if (last) void action.run("finish", finish);
    else go(ids[at + 1], true);
  };

  const STEPS: Record<OnboardingStepId, Step> = {
    welcome: {
      title: "Welcome to OpenBot",
      body: "Give work to Bots in plain words. They tell you when it's done.",
      hero: <BotOrb seed="openbot" name="OpenBot" size={96} state="working" />,
      content: <AskFirst />,
      ready: true,
    },
    ai: {
      title: "Connect your AI",
      body: "Bots need an AI model to work. It's personal to you and never shared with your organization.",
      content: (
        <View className="gap-6">
          <ConnectAi framed onConnectedChange={setAiConnected} />
          {/*
           * Who is signed in, and the way out, at the end of the choices and away from Continue: under the
           * button it was one slip of the thumb from signing out.
           */}
          <View className="flex-row items-center justify-between gap-3 px-3">
            <Text tone="muted" numberOfLines={1} className="flex-1 text-[13px]">
              {email ? `Signed in as ${email}` : ""}
            </Text>
            <Text
              accessibilityRole="button"
              className="font-medium text-[13px]"
              onPress={out.busy ? undefined : out.signOut}
            >
              {out.label}
            </Text>
          </View>
        </View>
      ),
      ready: aiConnected,
    },
    name: {
      title: "What should we call you?",
      body: "You can change your name later in Settings.",
      hero: (
        <BotOrb
          seed="openbot"
          name="OpenBot"
          size={96}
          state={done ? "idle" : "working"}
        />
      ),
      content: (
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
    },
  };
  const step = STEPS[current];

  return (
    <Animated.View style={[{ flex: 1 }, fading]}>
      <OnboardingFrame
        stepKey={current}
        forward={forward}
        at={at}
        of={ids.length}
        onBack={at > 0 && !busy ? () => go(ids[at - 1], false) : undefined}
        hero={step.hero}
        title={step.title}
        body={step.body}
        notice={
          action.error
            ? current === "name"
              ? action.error
              : "Couldn't finish setting up. Try again."
            : undefined
        }
        primary={{
          label: done
            ? "All set"
            : action.busy === "finish"
              ? "Saving…"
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
