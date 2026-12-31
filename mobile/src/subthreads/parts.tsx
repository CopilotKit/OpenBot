import MenuView from "@expo/ui/community/menu";
import { type ReactNode, useEffect, useRef } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { cn, Icon, Text } from "../components";
import {
  IconChevronRight,
  IconFilter,
  IconGripVertical,
  IconX,
} from "../icons";
import { useRedesignColors } from "../use-redesign-colors";
import {
  DRIVER_FILTER_LABEL,
  DRIVER_FILTERS,
  type DriverFilter,
} from "./sections";
import { dropIndex, yieldOffset } from "./swipe";

/**
 * A section's heading: its title, which folds and unfolds it while it has rows, and for Subthreads the driver filter's
 * funnel at its end. The design's heading: 13 points, muted, 44 points tall.
 */
export function SectionHeading({
  title,
  folded,
  onToggle,
  filter,
  onFilter,
}: {
  title: string;
  /** Undefined while the section has no rows: nothing to fold. */
  folded?: boolean;
  onToggle?: () => void;
  filter?: DriverFilter;
  onFilter?: (filter: DriverFilter) => void;
}) {
  // The design's subhead colour where the new design's colours are; else the scheme's muted.
  const muted = useRedesignColors()?.["muted-foreground"];
  const label = (
    <Text
      {...(muted ? { style: { color: muted } } : { tone: "muted" })}
      className="font-medium text-[13px] leading-5 tracking-[-0.13px]"
    >
      {title}
    </Text>
  );
  return (
    <View className="h-11 flex-row items-center justify-between">
      {folded === undefined ? (
        <View accessibilityRole="header" className="px-3">
          {label}
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded: !folded }}
          onPress={onToggle}
          className="h-11 flex-row items-center gap-[5px] px-3"
        >
          {label}
          <View
            style={{
              opacity: 0.86,
              transform: [{ rotate: folded ? "0deg" : "90deg" }],
            }}
          >
            <Icon icon={IconChevronRight} size={13} color="accent-muted" />
          </View>
        </Pressable>
      )}
      {filter && onFilter ? (
        <MenuView
          title="Filter subthreads"
          actions={DRIVER_FILTERS.map((choice) => ({
            id: choice,
            title: DRIVER_FILTER_LABEL[choice],
            state: choice === filter ? "on" : "off",
          }))}
          onPressAction={({ nativeEvent }) => {
            const chosen = DRIVER_FILTERS.find(
              (choice) => choice === nativeEvent.event,
            );
            if (chosen) onFilter(chosen);
          }}
        >
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={`Filter subthreads, ${DRIVER_FILTER_LABEL[filter]}`}
            className="size-11 items-center justify-center"
          >
            <Icon icon={IconFilter} size={16} color="accent-muted" />
          </View>
        </MenuView>
      ) : null}
    </View>
  );
}

/** How long the way back stays offered after an archive. */
export const UNDO_MS = 6500;

/**
 * What was just done to a subthread, with Undo, at the bottom of the list for 6.5 seconds, as the design's toast: one
 * line, Undo, and a close button. A screen reader hears it with the way back.
 */
export function UndoToast({
  message,
  onUndo,
  onClose,
}: {
  message: string;
  onUndo: () => void;
  onClose: () => void;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${message}. Undo available.`);
    const timer = setTimeout(() => close.current(), UNDO_MS);
    return () => clearTimeout(timer);
  }, [message]);
  return (
    <View
      pointerEvents="box-none"
      className="absolute right-0 bottom-0 left-0 items-center pb-6"
    >
      <View
        accessibilityLiveRegion="polite"
        className="flex-row items-center gap-1 rounded-[3px] border border-border bg-background py-1 pr-[5px] pl-3.5"
      >
        <Text className="text-[13px] leading-5">{message}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Undo"
          onPress={onUndo}
          className="min-h-11 min-w-11 items-center justify-center px-2"
        >
          <Text className="font-semibold text-[13px] leading-5">Undo</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          className="size-11 items-center justify-center"
        >
          <Icon icon={IconX} size={14} color="accent-muted" />
        </Pressable>
      </View>
    </View>
  );
}

/** Where a pin is while one is lifted: which, how far the finger moved it, and each shown pin's height. */
export type PinDrag = {
  lifted: SharedValue<number>;
  dy: SharedValue<number>;
  heights: SharedValue<number[]>;
};

/**
 * A pin, in the pins' order: it follows the finger while lifted by its grip, and steps aside while another passes over
 * it, as the design's sort. The grip lifts it at once; let go, it lands where it is drawn (`onDrop`).
 */
export function SortablePin({
  index,
  drag,
  onDrop,
  children,
}: {
  index: number;
  drag: PinDrag;
  onDrop: (from: number, to: number) => void;
  children: (grip: ReactNode) => ReactNode;
}) {
  const { lifted, dy, heights } = drag;
  const pan = usePanGesture({
    minDistance: 0,
    onActivate: () => {
      lifted.value = index;
      dy.value = 0;
    },
    onUpdate: (event) => {
      dy.value = event.translationY;
    },
    onDeactivate: () => {
      const to = dropIndex(heights.value, index, dy.value);
      lifted.value = -1;
      dy.value = 0;
      runOnJS(onDrop)(index, to);
    },
    onFinalize: () => {
      if (lifted.value === index) lifted.value = -1;
    },
  });
  const moving = useAnimatedStyle(() => {
    const from = lifted.value;
    if (from < 0) return { transform: [{ translateY: 0 }], zIndex: 0 };
    if (from === index)
      return {
        transform: [{ translateY: dy.value }],
        zIndex: 2,
        shadowColor: "#000",
        shadowOpacity: 0.12,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 4 },
        elevation: 4,
      };
    const to = dropIndex(heights.value, from, dy.value);
    return {
      transform: [
        {
          translateY: withTiming(
            yieldOffset(index, from, to, heights.value[from] ?? 0),
            { duration: 135 },
          ),
        },
      ],
      zIndex: 0,
    };
  });
  const grip = (
    <GestureDetector gesture={pan}>
      <View
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        className="size-11 items-center justify-center"
      >
        <Icon icon={IconGripVertical} size={16} color="accent-muted" />
      </View>
    </GestureDetector>
  );
  return (
    <Animated.View
      style={moving}
      onLayout={(event) => {
        const height = event.nativeEvent.layout.height;
        const next = [...heights.value];
        next[index] = height;
        heights.value = next;
      }}
    >
      {children(grip)}
    </Animated.View>
  );
}

/** The empty line under Subthreads when the filter leaves nothing. */
export function NoHits({ children }: { children: string }) {
  return (
    <Text
      tone="muted"
      className={cn("mx-3 my-1.5 text-sm leading-5")}
      accessibilityLiveRegion="polite"
    >
      {children}
    </Text>
  );
}
