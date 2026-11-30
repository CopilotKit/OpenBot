import { type ReactNode, useEffect, useRef } from "react";
import { Pressable, View } from "react-native";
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

/** What a row offers when it is swiped: `danger` for what deletes. */
export type SwipeAction = {
  label: string;
  /** What a screen reader calls it: the label names no row ("Delete HillClimbing"). */
  accessibilityLabel?: string;
  icon: TablerIcon;
  tone?: "default" | "danger";
  onPress: () => void;
};

/** How wide the action's button is, and the room on each side of it. */
const WIDTH = 76;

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
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          onPress={onPress}
          className={cn(
            "flex-1 items-center justify-center rounded-2xl active:opacity-80",
            danger ? "bg-danger" : "bg-fill",
          )}
          style={{ width: WIDTH, borderCurve: "continuous" }}
        >
          <Icon
            icon={action.icon}
            size={22}
            color={danger ? "accent-danger-foreground" : "accent-foreground"}
          />
          <Text
            className={cn(
              "font-medium text-xs leading-[14px]",
              danger ? "text-danger-foreground" : "text-foreground",
            )}
          >
            {action.label}
          </Text>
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
      rightThreshold={WIDTH / 2}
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
        accessibilityActions={[
          {
            name: "activate-swipe",
            label: action.accessibilityLabel ?? action.label,
          },
        ]}
        onAccessibilityAction={act}
      >
        {children}
      </View>
    </Swipeable>
  );
}
