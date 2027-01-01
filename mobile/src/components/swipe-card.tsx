import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import Swipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useCSSVariable } from "uniwind";
import type { TablerIcon } from "../icons";
import { Icon } from "./icon";
import { Text } from "./text";

/** The one way a card can be swiped, to the left, and what it does: only something the person can take back. */
export type CardSwipe = {
  /** What the swipe does, in a word or two: drawn in the room the card leaves, and what a screen reader offers. */
  label: string;
  icon: TablerIcon;
  onSwipe: () => void;
};

/** What a screen reader offers on the card beside its swipe: a press of one of the card's own buttons, never a swipe. */
export type CardAction = {
  /** The action's name, for the screen reader's event. */
  name: string;
  /** What a screen reader calls it: the same words as the button it stands for. */
  label: string;
  onPress: () => void;
};

/** How far a card is pulled before letting go does it: under this, it springs back and nothing happens. */
const COMMIT = 96;

/** What shows in the room the card leaves: the swipe's glyph and word, growing in as the card is pulled. */
function Behind({
  swipe,
  progress,
}: {
  swipe: CardSwipe;
  progress: SharedValue<number>;
}) {
  const { width } = useWindowDimensions();
  const arriving = useAnimatedStyle(() => {
    const along = Math.min(1, Math.max(0, progress.value * 4));
    return { opacity: along, transform: [{ scale: 0.85 + 0.15 * along }] };
  });
  return (
    <View
      style={{ width }}
      className="flex-row items-center justify-end bg-fill px-6"
    >
      <Animated.View style={arriving} className="flex-row items-center gap-2">
        <Icon icon={swipe.icon} size={20} color="accent-foreground" />
        <Text variant="label" className="text-foreground">
          {swipe.label}
        </Text>
      </Animated.View>
    </View>
  );
}

/**
 * A card on a list that a swipe to the left dismisses, with Undo. Pulled past a short distance and let go, the card
 * goes the rest of the way; pulled less, it springs back. What it does is drawn in the room the card leaves as it
 * moves, so it is never a surprise.
 *
 * It has no swipe to the right, on purpose: a swipe can fire by accident, so no swipe ever starts work, answers,
 * approves or takes over (the gesture contract: a swipe only looks or dismisses). What the card does beyond that is
 * its own buttons, pressed; a screen reader offers them on the card too (`actions`), beside the dismiss.
 *
 * A dismiss that can't be taken back is the screen's to soften (./../pending-hide.ts: hidden at once, sent after Undo).
 */
export function SwipeCard({
  dismiss,
  actions = [],
  disabled,
  children,
}: {
  dismiss?: CardSwipe;
  /** The card's buttons, offered to a screen reader on the card. Never a swipe. */
  actions?: CardAction[];
  disabled?: boolean;
  children: ReactNode;
}) {
  const ground = useCSSVariable("--color-background") as string | undefined;
  if (!dismiss && actions.length === 0) return children;
  const offered = [
    ...actions.map(({ name, label }) => ({ name, label })),
    ...(dismiss ? [{ name: "dismiss", label: dismiss.label }] : []),
  ];
  const card = (
    <View
      accessibilityActions={offered}
      onAccessibilityAction={(event) => {
        const name = event.nativeEvent.actionName;
        if (name === "dismiss") dismiss?.onSwipe();
        else actions.find((action) => action.name === name)?.onPress();
      }}
    >
      {children}
    </View>
  );
  if (!dismiss) return card;
  return (
    <Swipeable
      enabled={!disabled}
      friction={1}
      rightThreshold={COMMIT}
      overshootRight={false}
      childrenContainerStyle={{ backgroundColor: ground }}
      renderRightActions={(progress) => (
        <Behind swipe={dismiss} progress={progress} />
      )}
      onSwipeableOpen={() => dismiss.onSwipe()}
    >
      {card}
    </Swipeable>
  );
}
