/**
 * The pictures onboarding shows, drawn as the web app draws them (app/src/components/onboarding/demos): a short reel
 * of what OpenBot does, under each step's words. Each scene plays in beats of 2.4 seconds, and the reel moves to the
 * next scene every three beats, with a fade. Nothing in them can be pressed: a screen reader reads each as one
 * picture. With less motion asked for, each scene holds the beat that says the most, and the reel doesn't move on.
 *
 * Two scenes: asking a Bot in plain words, and the Bots a person can work with. The web app's third, a Bot's own
 * computer, is for OpenBot on a computer and is left out.
 */
import { useCallback, useEffect, useState } from "react";
import { AppState, View } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  useReducedMotion,
} from "react-native-reanimated";
import { everyBot } from "../api";
import { BotOrb, Icon, Text } from "../components";
import { cn } from "../components/cn";
import { IconArrowUp, IconMicrophone, IconPlus } from "../icons";
import { useLoad } from "../use-load";

/** One beat of a scene, as the web app's DemoStage. */
const BEAT_MS = 2400;
/** A scene is three beats. */
const SCENE_MS = BEAT_MS * 3;
/** How fast the request types itself, a character at a time. */
const CHARACTER_MS = 38;

/** Whether the app is in front: a scene doesn't play behind another app. */
function useInFront(): boolean {
  const [front, setFront] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setFront(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  return front;
}

/** The beat a scene is on, 0 to `beats - 1`, going round. Held at `rest` with less motion. */
function useBeat(
  beats: number,
  rest: number,
): { beat: number; playing: boolean } {
  const reduced = useReducedMotion();
  const front = useInFront();
  const playing = !reduced && front;
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!playing) return;
    setBeat(0);
    const timer = setInterval(
      () => setBeat((now) => (now + 1) % beats),
      BEAT_MS,
    );
    return () => clearInterval(timer);
  }, [playing, beats]);
  return { beat: playing ? beat : rest, playing };
}

/** A picture's ground: a rounded panel in the page's quieter fill. */
function IllustrationFrame({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      pointerEvents="none"
      className={cn(
        "w-full overflow-hidden rounded-2xl border border-border bg-fill/60",
        className,
      )}
    >
      {children}
    </View>
  );
}

export const WELCOME_REQUEST =
  "Find somewhere near the office for a team dinner on Friday, for eight.";

/** `text` typed out a character at a time while `active`, else whole. */
function useTyped(text: string, active: boolean): string {
  const [shown, setShown] = useState(active ? 0 : text.length);
  useEffect(() => {
    if (!active) {
      setShown(text.length);
      return;
    }
    setShown(0);
    const timer = setInterval(
      () =>
        setShown((count) => {
          if (count >= text.length) {
            clearInterval(timer);
            return count;
          }
          return count + 1;
        }),
      CHARACTER_MS,
    );
    return () => clearInterval(timer);
  }, [text, active]);
  return text.slice(0, shown);
}

/** Somebody asks a Bot in plain words: it listens, works on it, and says it found something. */
function WelcomeDemo() {
  const { beat, playing } = useBeat(3, 0);
  const typing = beat === 0;
  const typed = useTyped(WELCOME_REQUEST, typing && playing);
  const sent = !typing;
  return (
    <IllustrationFrame
      label={`A message box where somebody asks a Bot: ${WELCOME_REQUEST}`}
      className="items-center gap-8 px-5 pt-12 pb-8"
    >
      <BotOrb
        seed="openbot"
        name="A Bot"
        size={72}
        state={playing && beat < 2 ? "working" : "idle"}
      />
      <View className="w-full">
        <View
          className="min-h-[120px] justify-between gap-3 rounded-2xl border border-border bg-surface/80 p-3"
          style={{ borderCurve: "continuous" }}
        >
          <Text
            className={cn(
              "min-h-10 px-1 pt-1 text-sm",
              sent && playing ? "text-muted" : "text-foreground",
            )}
          >
            {sent && playing ? WELCOME_REQUEST : typed}
            {typing && playing ? (
              <Text className="text-foreground">|</Text>
            ) : null}
          </Text>
          <View className="flex-row items-center justify-between">
            <View className="size-8 items-center justify-center rounded-full">
              <Icon icon={IconPlus} size={16} color="accent-muted" />
            </View>
            <View className="flex-row items-center gap-1.5">
              <View className="size-8 items-center justify-center rounded-full">
                <Icon icon={IconMicrophone} size={16} color="accent-muted" />
              </View>
              <View
                className={cn(
                  "size-8 items-center justify-center rounded-full",
                  typed.length > 0 || sent ? "bg-foreground/70" : "bg-fill",
                )}
              >
                <Icon
                  icon={IconArrowUp}
                  size={16}
                  color={
                    typed.length > 0 || sent
                      ? "accent-background"
                      : "accent-muted"
                  }
                />
              </View>
            </View>
          </View>
        </View>
        <View
          className={cn(
            "mt-3 h-4 flex-row items-center justify-center gap-1.5",
            sent ? "opacity-100" : "opacity-0",
          )}
        >
          <View
            className={cn(
              "size-1.5 rounded-full",
              beat === 2 ? "bg-success" : "bg-muted",
            )}
          />
          <Text
            className={cn(
              "text-xs",
              beat === 2 ? "text-success" : "text-muted",
            )}
          >
            {beat === 2 ? "Found three places" : "Working on it"}
          </Text>
        </View>
      </View>
    </IllustrationFrame>
  );
}

type TeamCard = {
  id: string;
  name: string;
  seed: string;
  role?: string;
  example?: boolean;
};

const EXAMPLES: TeamCard[] = [
  {
    id: "example-research",
    name: "Research Analyst",
    seed: "example-research",
    example: true,
  },
  {
    id: "example-data",
    name: "Data Analyst",
    seed: "data-analyst",
    example: true,
  },
  {
    id: "example-support",
    name: "Support Desk",
    seed: "example-support-agent",
    example: true,
  },
];

/** The Bots a person can work with: one at a time is working, and the last card is one of their own. */
function TeamDemo() {
  const loadBots = useCallback(() => everyBot(), []);
  const bots = useLoad(loadBots);
  // Bots others share with them first, then examples to make three, as the web app's.
  const shared = (bots.data ?? [])
    .filter((bot) => !bot.mine && bot.visibility === "public")
    .slice(0, 3)
    .map<TeamCard>((bot) => ({
      id: bot.id,
      name: bot.name,
      seed: bot.avatarSeed || bot.id,
      role: bot.title ?? undefined,
    }));
  const cards = [...shared, ...EXAMPLES.slice(shared.length)];
  const { beat, playing } = useBeat(cards.length, -1);
  return (
    <IllustrationFrame
      label={`Bots you can work with: ${cards
        .map(
          (card) => `${card.name} (${card.example ? "example" : "available"})`,
        )
        .join(", ")}, and one of your own`}
      className="gap-2.5 p-4"
    >
      {cards.map((card, at) => {
        const working = playing && at === beat;
        return (
          <View
            key={card.id}
            className={cn(
              "flex-row items-center gap-3 rounded-xl border border-border bg-surface p-3",
              card.example && "opacity-75",
            )}
          >
            <BotOrb
              seed={card.seed}
              name={card.name}
              size={44}
              state={working ? "working" : "idle"}
            />
            <View className="flex-1">
              <Text numberOfLines={1} className="font-medium text-sm">
                {card.name}
              </Text>
              <Text numberOfLines={1} tone="muted" className="text-xs">
                {card.example ? "Example" : card.role || "Ready"}
              </Text>
            </View>
            <View
              className={cn(
                "flex-row items-center gap-1",
                working ? "opacity-100" : "opacity-0",
              )}
            >
              <View className="size-1.5 rounded-full bg-muted" />
              <Text tone="muted" className="text-xs">
                Working
              </Text>
            </View>
          </View>
        );
      })}
      <View className="flex-row items-center gap-3 rounded-xl border border-foreground/25 border-dashed p-3">
        <View className="size-11 rounded-full border border-foreground/30 border-dashed" />
        <Text
          numberOfLines={1}
          className="font-medium text-foreground/70 text-sm"
        >
          Your own Bot
        </Text>
      </View>
    </IllustrationFrame>
  );
}

const SCENES = [
  {
    id: "welcome",
    caption:
      "Ask in plain words. A Bot does the work and tells you when it's done.",
    draw: () => <WelcomeDemo />,
  },
  {
    id: "team",
    caption: "Pick a Bot for the job, or make your own.",
    draw: () => <TeamDemo />,
  },
] as const;

/** The scenes, one after another, with a dot for each under them. */
export function IntroReel() {
  const reduced = useReducedMotion();
  const front = useInFront();
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (reduced || !front) return;
    const timer = setInterval(
      () => setAt((now) => (now + 1) % SCENES.length),
      SCENE_MS,
    );
    return () => clearInterval(timer);
  }, [reduced, front]);
  const scene = SCENES[at % SCENES.length] ?? SCENES[0];
  return (
    <View className="w-full items-center gap-5">
      <Animated.View
        key={scene.id}
        entering={FadeIn.duration(400)}
        exiting={FadeOut.duration(400)}
        className="w-full items-center gap-5"
      >
        {scene.draw()}
        <Text tone="muted" className="max-w-[384px] text-center text-sm">
          {scene.caption}
        </Text>
      </Animated.View>
      <View className="flex-row gap-1.5" accessibilityElementsHidden>
        {SCENES.map((candidate) => (
          <View
            key={candidate.id}
            className={cn(
              "h-1.5 rounded-full",
              candidate.id === scene.id
                ? "w-5 bg-foreground"
                : "w-1.5 bg-foreground/20",
            )}
          />
        ))}
      </View>
    </View>
  );
}
