import { type ReactNode, useRef } from "react";
import { useWindowDimensions, View } from "react-native";
import Swipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useCSSVariable } from "uniwind";
import type { TablerIcon } from "../icons";
import { cn } from "./cn";
import { Icon } from "./icon";
import { Text } from "./text";

/** One way a card can be swiped, and what it does. */
export type CardSwipe = {
  /** What the swipe does, in a word or two: drawn in the room the card leaves, and what a screen reader offers. */
  label: string;
  icon: TablerIcon;
  onSwipe: () => void;
};

/** How far a card is pulled before letting go does it: under this, it springs back and nothing happens. */
const COMMIT = 96;

/** What shows in the room the card leaves: the swipe's glyph and word, growing in as the card is pulled. */
function Behind({
  swipe,
  progress,
  tone,
  side,
}: {
  swipe: CardSwipe;
  progress: SharedValue<number>;
  tone: "accept" | "dismiss";
  side: "start" | "end";
}) {
  const { width } = useWindowDimensions();
  const arriving = useAnimatedStyle(() => {
    const along = Math.min(1, Math.max(0, progress.value * 4));
    return { opacity: along, transform: [{ scale: 0.85 + 0.15 * along }] };
  });
  const accept = tone === "accept";
  return (
    <View
      style={{ width }}
      className={cn(
        "flex-row items-center px-6",
        side === "start" ? "justify-start" : "justify-end",
        accept ? "bg-accent" : "bg-fill",
      )}
    >
      <Animated.View style={arriving} className="flex-row items-center gap-2">
        <Icon
          icon={swipe.icon}
          size={20}
          color={accept ? "accent-accent-foreground" : "accent-foreground"}
        />
        <Text
          variant="label"
          className={accept ? "text-accent-foreground" : "text-foreground"}
        >
          {swipe.label}
        </Text>
      </Animated.View>
    </View>
  );
}

/**
 * A card on a list that is swiped to decide it, as Claude Duet's are: right to accept, left to dismiss. Pulled past a
 * short distance and let go, the card goes the rest of the way and the swipe is done; pulled less, it springs back.
 * What each does is drawn in the room the card leaves as it moves, so it is never a surprise. The card's own buttons
 * do the same, for anybody who would rather press, and a screen reader offers both on the card.
 *
 * A dismiss that can't be taken back is the screen's to soften (./../pending-hide.ts: hidden at once, sent after Undo).
 */
export function SwipeCard({
  accept,
  dismiss,
  disabled,
  children,
}: {
  accept?: CardSwipe;
  dismiss?: CardSwipe;
  disabled?: boolean;
  children: ReactNode;
}) {
  const swipeable = useRef<SwipeableMethods>(null);
  // The card's offset as it moves: which way it went is read off it, whatever the library calls the side.
  const offset = useRef<SharedValue<number> | null>(null);
  const ground = useCSSVariable("--color-background") as string | undefined;
  if (!accept && !dismiss) return children;
  const actions = [
    ...(accept ? [{ name: "accept", label: accept.label }] : []),
    ...(dismiss ? [{ name: "dismiss", label: dismiss.label }] : []),
  ];
  return (
    <Swipeable
      ref={swipeable}
      enabled={!disabled}
      friction={1}
      leftThreshold={COMMIT}
      rightThreshold={COMMIT}
      overshootLeft={false}
      overshootRight={false}
      childrenContainerStyle={{ backgroundColor: ground }}
      renderLeftActions={
        accept
          ? (progress, translation) => {
              offset.current = translation;
              return (
                <Behind
                  swipe={accept}
                  progress={progress}
                  tone="accept"
                  side="start"
                />
              );
            }
          : undefined
      }
      renderRightActions={
        dismiss
          ? (progress, translation) => {
              offset.current = translation;
              return (
                <Behind
                  swipe={dismiss}
                  progress={progress}
                  tone="dismiss"
                  side="end"
                />
              );
            }
          : undefined
      }
      onSwipeableOpen={() => {
        const moved = offset.current?.value ?? 0;
        if (moved > 0) {
          // Accepting opens somewhere else: the card comes back for when the person returns.
          swipeable.current?.close();
          accept?.onSwipe();
        } else if (moved < 0) dismiss?.onSwipe();
      }}
    >
      <View
        accessibilityActions={actions}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "accept") accept?.onSwipe();
          if (event.nativeEvent.actionName === "dismiss") dismiss?.onSwipe();
        }}
      >
        {children}
      </View>
    </Swipeable>
  );
}
