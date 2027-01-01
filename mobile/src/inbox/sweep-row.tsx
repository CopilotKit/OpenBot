import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useCSSVariable } from "uniwind";
import { cn, Icon, Text } from "../components";
import type { TablerIcon } from "../icons";
import { useRedesignColors } from "../use-redesign-colors";
import {
  restingFor,
  SWEEP,
  type SweepEnd,
  type SweepState,
  sweepBegin,
  sweepEnd,
  sweepMove,
} from "./sweep";

/** One side's action: what it says, its glyph, and what a tap on it (or a full swipe) does. */
export type SweepAction = {
  label: string;
  /** What a screen reader says: the action with the row's title. */
  description: string;
  icon: TablerIcon;
  onPress: () => void;
};

/** The spring the row settles on, the design's (stiffness 790, damping 51, mass 0.83). */
const SETTLE = { stiffness: 790, damping: 51, mass: 0.83 } as const;

/** The one row resting open, so opening a second closes the first. */
let open: { close: () => void } | null = null;

/**
 * An Inbox row that swipes (./sweep.ts): right shows its review, left its dismissal. A short swipe leaves the action
 * showing for a tap; a full swipe does it; neither ever starts work, answers or approves. The list keeps every vertical
 * touch: a turn to scrolling, a second finger or the system taking the touch puts the row back and does nothing.
 *
 * Screen readers get both actions on the row itself, by name.
 */
export function SweepRow({
  review,
  dismiss,
  enabled = true,
  restsOpen,
  children,
}: {
  review?: SweepAction;
  dismiss?: SweepAction;
  enabled?: boolean;
  /** Drawn already swiped open on this side, as a short swipe leaves it: the gallery's sample of a swiped row. */
  restsOpen?: "review" | "dismiss";
  children: ReactNode;
}) {
  const { width: screenWidth } = useWindowDimensions();
  const [width, setWidth] = useState(screenWidth);
  const slide = useSharedValue(0);
  const state = useRef<SweepState | null>(null);
  const resting = useRef(0);
  const [side, setSide] = useState<"review" | "dismiss" | null>(null);
  const [ready, setReady] = useState(false);
  const self = useRef({
    close: () => settle({ kind: "close" }),
  }).current;

  function settle(end: SweepEnd) {
    const to = restingFor(end);
    resting.current = to;
    slide.value = withSpring(to, SETTLE);
    setReady(false);
    setSide(to > 0 ? "review" : to < 0 ? "dismiss" : null);
    if (to !== 0) {
      if (open && open !== self) open.close();
      open = self;
    } else if (open === self) open = null;
  }

  useEffect(
    () => () => {
      if (open === self) open = null;
    },
    [self],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: settled once, as it is first drawn.
  useEffect(() => {
    if (restsOpen) settle({ kind: "reveal", side: restsOpen });
  }, []);

  const pan = usePanGesture({
    enabled: enabled && Boolean(review || dismiss),
    runOnJS: true,
    manualActivation: true,
    onTouchesDown: (event) => {
      const touch = event.allTouches[0];
      // A second finger is a pinch or a mistake: back to rest.
      if (!touch || event.numberOfTouches > 1) {
        state.current = null;
        GestureStateManager.fail(event.handlerTag);
        settle({ kind: "close" });
        return;
      }
      if (open && open !== self) open.close();
      state.current = sweepBegin(
        { x: touch.absoluteX, y: touch.absoluteY, t: Date.now() },
        {
          width,
          screenWidth,
          canReview: Boolean(review),
          canDismiss: Boolean(dismiss),
          resting: resting.current,
        },
      );
    },
    onTouchesMove: (event) => {
      const now = state.current;
      const touch = event.allTouches[0];
      if (!now || !touch) return;
      const next = sweepMove(now, {
        x: touch.absoluteX,
        y: touch.absoluteY,
        t: Date.now(),
      });
      state.current = next;
      if (next.reset) {
        GestureStateManager.fail(event.handlerTag);
        settle({ kind: resting.current ? "close" : "none" });
        return;
      }
      if (next.active && !now.active)
        GestureStateManager.activate(event.handlerTag);
      if (next.active) {
        slide.value = next.slide;
        const showing =
          next.slide > 0 ? "review" : next.slide < 0 ? "dismiss" : null;
        if (showing !== side) setSide(showing);
        if (next.ready !== ready) setReady(next.ready);
      }
    },
    onTouchesUp: (event) => {
      const now = state.current;
      state.current = null;
      const touch = event.changedTouches[0] ?? event.allTouches[0];
      if (!now) return;
      const end = sweepEnd(now, {
        x: touch?.absoluteX ?? now.xLast,
        y: touch?.absoluteY ?? now.y,
        t: Date.now(),
      });
      finish(end);
    },
    onTouchesCancel: () => {
      const now = state.current;
      state.current = null;
      if (now)
        finish(sweepEnd(now, { x: now.xLast, y: now.y, t: Date.now() }, true));
    },
  });

  function finish(end: SweepEnd) {
    if (end.kind === "none") return;
    if (end.kind === "commit") {
      settle({ kind: "close" });
      // A full swipe does only what the side's action does on a tap: look, or dismiss with Undo.
      (end.side === "review" ? review : dismiss)?.onPress();
      return;
    }
    settle(end);
  }

  const moving = useAnimatedStyle(() => ({
    transform: [{ translateX: slide.value }],
  }));

  const actions = [
    ...(review ? [{ name: "review", label: review.description }] : []),
    ...(dismiss ? [{ name: "dismiss", label: dismiss.description }] : []),
  ];

  return (
    <View
      className="overflow-hidden rounded-md bg-background"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {review && side === "review" ? (
        <Behind
          action={review}
          ready={ready}
          start
          onPress={() => {
            settle({ kind: "close" });
            review.onPress();
          }}
        />
      ) : null}
      {dismiss && side === "dismiss" ? (
        <Behind
          action={dismiss}
          ready={ready}
          onPress={() => {
            settle({ kind: "close" });
            dismiss.onPress();
          }}
        />
      ) : null}
      <GestureDetector gesture={pan}>
        <Animated.View
          style={moving}
          className="bg-background"
          accessibilityActions={actions}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === "review") review?.onPress();
            if (event.nativeEvent.actionName === "dismiss") dismiss?.onPress();
          }}
        >
          {children}
        </Animated.View>
      </GestureDetector>
      {side === "dismiss" ? <EdgeFade /> : null}
      {side === "review" ? <EdgeFade end /> : null}
    </View>
  );
}

/**
 * The design's soft edge (`.sweepRow[data-side]`'s 18-point mask): where the row rests open, the edge its title slides
 * past fades into the page; the action's side stays crisp.
 */
function EdgeFade({ end = false }: { end?: boolean }) {
  const ground = useCSSVariable("--color-background") as string | undefined;
  if (!ground) return null;
  const id = end ? "sweep-fade-end" : "sweep-fade-start";
  return (
    <View
      pointerEvents="none"
      className={cn(
        "absolute top-0 bottom-0 w-[18px]",
        end ? "right-0" : "left-0",
      )}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient
            id={id}
            x1={end ? "1" : "0"}
            y1="0"
            x2={end ? "0" : "1"}
            y2="0"
          >
            <Stop offset={0} stopColor={ground} stopOpacity={1} />
            <Stop offset={1} stopColor={ground} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/**
 * An action in the room the row leaves: 98 points wide, its glyph and word at 13 points, on the design's sweep colour
 * (`sweep`), and in the text colour, inverted, once letting go would do it.
 */
function Behind({
  action,
  ready,
  start = false,
  onPress,
}: {
  action: SweepAction;
  ready: boolean;
  start?: boolean;
  onPress: () => void;
}) {
  // At rest, the design's sweep where the new design's colours are; ready or pressed, the text colour.
  const room = useRedesignColors()?.sweep;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={action.description}
      onPress={onPress}
      style={({ pressed }) => ({
        width: SWEEP.action,
        ...(room && !ready && !pressed ? { backgroundColor: room } : {}),
      })}
      className={cn(
        "absolute top-0 bottom-0 min-h-11 flex-row items-center justify-center gap-1.5 rounded-md",
        start ? "left-0" : "right-0",
        ready
          ? "bg-foreground"
          : cn(!room && "bg-fill", "active:bg-foreground"),
      )}
    >
      <Icon
        icon={action.icon}
        size={16}
        color={ready ? "accent-background" : "accent-foreground"}
      />
      <Text
        // The design's `.sweepAction`: 550.
        weight={550}
        className={cn(
          "text-[13px] leading-[13px] tracking-[-0.16px]",
          ready ? "text-background" : "text-foreground",
        )}
      >
        {action.label}
      </Text>
    </Pressable>
  );
}
