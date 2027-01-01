import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  usePanGesture,
} from "react-native-gesture-handler";
import Swipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useCSSVariable } from "uniwind";
import type { TablerIcon } from "../icons";
import {
  abandoned,
  claim,
  fullSwipeDistance,
  release,
  stretched,
} from "../subthreads/swipe";
import { useRedesignColors } from "../use-redesign-colors";
import { cn } from "./cn";
import { Icon } from "./icon";
import { Text } from "./text";

/** What a row offers when it is swiped: `danger` for what deletes. */
export type SwipeAction = {
  /** What a screen reader calls it, with the row's name in it ("Delete HillClimbing"). Never drawn. */
  label: string;
  icon: TablerIcon;
  tone?: "default" | "danger";
  onPress: () => void;
};

/** The action's button: a square of this size, with its glyph alone. */
const SIZE = 52;

/** The one row whose action shows, so swiping a second row puts the first away, as the phone's lists do. */
let shown: { close: () => void } | null = null;

/** The action's button: it fades and grows into the room the row leaves as it is swiped. */
function Action({
  action,
  progress,
  onPress,
}: {
  action: SwipeAction;
  progress: SharedValue<number>;
  onPress: () => void;
}) {
  const arriving = useAnimatedStyle(() => {
    const along = Math.min(1, Math.max(0, progress.value));
    return { opacity: along, transform: [{ scale: 0.85 + 0.15 * along }] };
  });
  const danger = action.tone === "danger";
  return (
    <View className="py-1.5 pr-4 pl-2">
      <Animated.View style={[{ flex: 1 }, arriving]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={onPress}
          className={cn(
            "flex-1 items-center justify-center rounded-2xl active:opacity-80",
            danger ? "bg-danger" : "bg-fill",
          )}
          style={{ width: SIZE, borderCurve: "continuous" }}
        >
          <Icon
            icon={action.icon}
            size={24}
            color={danger ? "accent-danger-foreground" : "accent-foreground"}
          />
        </Pressable>
      </Animated.View>
    </View>
  );
}

/**
 * A row that can be swiped to the left for one action, as the phone's own lists are: the row slides, the action's
 * button is in the room it leaves, and a tap on the button does it. A swipe alone never does: what these do can't
 * be taken back. Without an `action` it is the row and nothing else.
 *
 * The same action is the row's own for somebody who can't swipe: a screen reader offers it on the row.
 */
export function SwipeRow({
  action,
  disabled,
  children,
}: {
  action?: SwipeAction;
  disabled?: boolean;
  children: ReactNode;
}) {
  const swipeable = useRef<SwipeableMethods>(null);
  const self = useRef({ close: () => swipeable.current?.close() }).current;
  // The row slides over its action, so it has the page's ground: a row with none would show the action through it.
  const ground = useCSSVariable("--color-background") as string | undefined;
  useEffect(
    () => () => {
      if (shown === self) shown = null;
    },
    [self],
  );
  if (!action) return children;
  const act = () => {
    self.close();
    action.onPress();
  };
  return (
    <Swipeable
      ref={swipeable}
      enabled={!disabled}
      overshootRight={false}
      rightThreshold={SIZE / 2}
      childrenContainerStyle={{ backgroundColor: ground }}
      onSwipeableWillOpen={() => {
        if (shown !== self) shown?.close();
        shown = self;
      }}
      onSwipeableClose={() => {
        if (shown === self) shown = null;
      }}
      renderRightActions={(progress) => (
        <Action action={action} progress={progress} onPress={act} />
      )}
    >
      <View
        accessibilityActions={[{ name: "activate-swipe", label: action.label }]}
        onAccessibilityAction={act}
      >
        {children}
      </View>
    </Swipeable>
  );
}

/* ---- The new design's swipe (the design's gesture contract, ../subthreads/swipe.ts). ---- */

/** What a swipe to the left reveals: a button with its glyph and a word, which a tap does. */
export type SweepAction = {
  /** The word drawn on the button ("Pin"). */
  title: string;
  /** What a screen reader calls it, with the row's name in it ("Pin Quarterly pipeline review"). */
  label: string;
  icon: TablerIcon;
  onPress: () => void;
};

/** The revealed action's width: the design's Pin. */
const SWEEP_WIDTH = 84;

/** The one row whose action shows; swiping another puts it away, and so does the list starting to scroll. */
let swept: { close: () => void } | null = null;

/** Put away whichever row has its action showing: the list scrolled, or something else was touched. */
export function closeSweptRow() {
  swept?.close();
  swept = null;
}

/**
 * A row of the new design that a swipe to the left slides aside, as the design's gesture contract has it: the list
 * keeps vertical travel and the system keeps its edges; released, the row reveals its action, which needs a tap. A
 * full swipe completes only `commit`, for what can be taken back (a dismissal with Undo); without one, the row
 * stretches past its action and goes no further. A screen reader has the same action on the row.
 */
export function SweepRow({
  action,
  commit,
  disabled,
  children,
}: {
  action: SweepAction;
  /** What a full swipe does: only something the person can take back. */
  commit?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const windowWidth = useWindowDimensions().width;
  const room = useRedesignColors()?.accent;
  const offset = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const initial = useSharedValue(0);
  const rowWidth = useSharedValue(0);
  const [open, setOpen] = useState(false);
  const self = useRef({
    close: () => {
      offset.value = withTiming(0, { duration: 180 });
      setOpen(false);
    },
  }).current;
  useEffect(
    () => () => {
      if (swept === self) swept = null;
    },
    [self],
  );
  const opened = (now: boolean) => {
    if (now && swept !== self) swept?.close();
    if (now) swept = self;
    else if (swept === self) swept = null;
    setOpen(now);
  };
  const committed = () => {
    opened(false);
    commit?.();
  };
  const full = commit !== undefined;
  const pan = usePanGesture({
    manualActivation: true,
    enabled: !disabled,
    onTouchesDown: (event) => {
      // A second finger is a pinch or a scroll, never a swipe.
      if (event.numberOfTouches > 1) {
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      const touch = event.allTouches[0];
      if (!touch) return;
      startX.value = touch.absoluteX;
      startY.value = touch.absoluteY;
      initial.value = offset.value;
    },
    onTouchesMove: (event) => {
      const touch = event.allTouches[0];
      if (!touch || event.state === 4) return;
      const decided = claim(
        touch.absoluteX - startX.value,
        touch.absoluteY - startY.value,
        startX.value,
        windowWidth,
      );
      if (decided === "swipe") GestureStateManager.activate(event.handlerTag);
      else if (decided === "scroll") GestureStateManager.fail(event.handlerTag);
    },
    onUpdate: (event) => {
      if (abandoned(event.translationX, event.translationY)) {
        offset.value = withTiming(0, { duration: 180 });
        GestureStateManager.fail(event.handlerTag);
        return;
      }
      // Only to the left: the row's one action is at its end.
      const along = Math.min(0, initial.value + event.translationX);
      offset.value = stretched(
        along,
        full ? fullSwipeDistance(rowWidth.value) : SWEEP_WIDTH,
      );
    },
    onDeactivate: (event) => {
      const outcome = release(
        offset.value,
        event.velocityX,
        full ? fullSwipeDistance(rowWidth.value) : null,
      );
      if (outcome === "commit") {
        offset.value = withTiming(0, { duration: 180 });
        runOnJS(committed)();
      } else if (outcome === "reveal") {
        offset.value = withSpring(-SWEEP_WIDTH, {
          velocity: event.velocityX,
          damping: 26,
          stiffness: 320,
        });
        runOnJS(opened)(true);
      } else {
        offset.value = withSpring(0, {
          velocity: event.velocityX,
          damping: 26,
          stiffness: 320,
        });
        runOnJS(opened)(false);
      }
    },
  });
  const sliding = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.value }],
  }));
  const showing = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, -offset.value / SWEEP_WIDTH)),
  }));
  const act = () => {
    self.close();
    if (swept === self) swept = null;
    action.onPress();
  };
  return (
    <View
      className="overflow-hidden rounded-[3px]"
      onLayout={(event) => {
        rowWidth.value = event.nativeEvent.layout.width;
      }}
      accessibilityActions={[{ name: "sweep", label: action.label }]}
      onAccessibilityAction={() => {
        action.onPress();
        AccessibilityInfo.announceForAccessibility(action.label);
      }}
    >
      <Animated.View
        style={[
          {
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            width: SWEEP_WIDTH,
          },
          showing,
        ]}
        // Hidden from touch and screen readers until revealed: the row's own action covers it till then.
        pointerEvents={open ? "auto" : "none"}
        importantForAccessibility={open ? "auto" : "no-hide-descendants"}
        accessibilityElementsHidden={!open}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={act}
          // At rest, the design's row tint where the new design's colours are; pressed, the text colour.
          style={({ pressed }) =>
            room && !pressed ? { backgroundColor: room } : undefined
          }
          className={cn(
            "flex-1 flex-row items-center justify-center gap-1.5 rounded-[3px] active:bg-foreground",
            !room && "bg-fill",
          )}
        >
          {({ pressed }) => (
            <>
              <Icon
                icon={action.icon}
                size={16}
                color={pressed ? "accent-background" : "accent-foreground"}
              />
              <Text
                className={cn(
                  "font-medium text-[13px] leading-[13px] tracking-[-0.16px]",
                  pressed && "text-background",
                )}
              >
                {action.title}
              </Text>
            </>
          )}
        </Pressable>
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View className="bg-background" style={sliding}>
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
