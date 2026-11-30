/**
 * The More menu: what has no tab of its own (./more-items.ts), in a small menu that rises from the tab bar's
 * last button and opens the screen that is picked. On iOS, where a tab that only held a list of five links
 * cost a screen and a second tap.
 *
 * It is the platform's chrome, so it is drawn as iOS draws a menu: its own glass where the phone has it (iOS 26)
 * and its blur material before that, SF Symbols, and a row to a line. A tap outside puts it away. It grows from
 * the corner it was called from, and only fades where the person asked for less motion.
 *
 * This is iOS's. Android's is Material's own menu (./more-menu.android.tsx), which opens above its button.
 *
 * It is drawn here and is not iOS's own menu (`@expo/ui`'s `Menu`) for where it stands: the system's menu opens
 * over the button that opens it, so it covered the tab bar, and it opens only from a press inside that button's
 * own frame, so it can't be hung from anything above the bar. This one stands clear of the bar.
 */
import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable } from "uniwind";
import { Text } from "./components";
import { MORE_ITEMS, type MoreItem, waitingLabel } from "./more-items";

/** How far the tab bar's top edge is above the home indicator's room, and the gap the menu leaves over it. */
const TAB_BAR = 54;
const GAP = 10;
const WIDTH = 248;
const RADIUS = 26;
const OPEN_MS = 260;
const CLOSE_MS = 150;

/**
 * The menu's ground: the phone's own glass, and its blur where there is none. Either stands off the screen by a
 * soft shadow under it, on a view of its own: one that clips to its corners would clip its shadow too. On a
 * light page glass alone has no edge to see.
 */
function Ground({ children }: { children: ReactNode }) {
  // A hairline in the scheme's border: on a light page, glass over white has no edge of its own to see.
  const edge = useCSSVariable("--color-border") as string | undefined;
  return (
    <View style={styles.lifted}>
      {isLiquidGlassAvailable() ? (
        <GlassView
          glassEffectStyle="regular"
          style={[styles.ground, styles.edged, { borderColor: edge }]}
        >
          {children}
        </GlassView>
      ) : (
        <View style={[styles.ground, styles.edged, { borderColor: edge }]}>
          <BlurView
            tint="systemMaterial"
            intensity={100}
            style={StyleSheet.absoluteFill}
          />
          {children}
        </View>
      )}
    </View>
  );
}

export function MoreMenu({
  open,
  onClose,
  count,
}: {
  open: boolean;
  onClose: () => void;
  /** How many things wait on the person, said beside Notifications. */
  count: number;
  /** Where the bar's last button is. Android's menu hangs from it (./more-menu.android.tsx); this one doesn't. */
  anchor?: StyleProp<ViewStyle>;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const [foreground, border] = useCSSVariable([
    "--color-foreground",
    "--color-border",
  ]) as (string | undefined)[];
  // Drawn until it has finished leaving, so closing is seen.
  const [drawn, setDrawn] = useState(open);
  const shown = useSharedValue(0);
  useEffect(() => {
    if (open) {
      setDrawn(true);
      shown.value = withTiming(1, {
        duration: OPEN_MS,
        easing: Easing.out(Easing.exp),
      });
      return;
    }
    shown.value = withTiming(
      0,
      { duration: CLOSE_MS, easing: Easing.in(Easing.quad) },
      (finished) => {
        if (finished) runOnJS(setDrawn)(false);
      },
    );
  }, [open, shown]);
  const rising = useAnimatedStyle(() => ({
    opacity: Math.min(1, shown.value * 1.6),
    transform: reduceMotion
      ? []
      : [
          { scale: 0.82 + 0.18 * shown.value },
          { translateY: 10 * (1 - shown.value) },
        ],
  }));

  const waiting = waitingLabel(count);

  const pick = useCallback(
    (item: MoreItem) => {
      onClose();
      router.push(item.route);
    },
    [onClose],
  );

  if (!drawn) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close menu"
      />
      <Animated.View
        accessibilityRole="menu"
        accessibilityViewIsModal
        style={[
          styles.menu,
          { bottom: Math.max(insets.bottom, 12) + TAB_BAR + GAP },
          rising,
        ]}
      >
        <Ground>
          {MORE_ITEMS.map((item, index) => (
            <View key={item.key}>
              {item.yourBots && !MORE_ITEMS[index - 1]?.yourBots ? (
                <View
                  style={[styles.rule, { backgroundColor: border }]}
                  accessibilityElementsHidden
                />
              ) : null}
              <Pressable
                accessibilityRole="menuitem"
                accessibilityLabel={
                  item.key === "notifications" && waiting
                    ? `${item.title}, ${waiting} waiting`
                    : item.title
                }
                onPress={() => pick(item)}
                className="active:bg-foreground/10"
                style={styles.row}
              >
                <SymbolView
                  name={item.sf as never}
                  size={22}
                  weight="regular"
                  tintColor={foreground}
                  style={styles.symbol}
                />
                <Text className="flex-1 text-[17px] leading-[22px]">
                  {item.title}
                </Text>
                {item.key === "notifications" && waiting ? (
                  <View className="h-[22px] min-w-[22px] items-center justify-center rounded-full bg-warning/15 px-1.5">
                    <Text className="font-semibold text-[13px] text-warning leading-[18px]">
                      {waiting}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            </View>
          ))}
        </Ground>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  menu: {
    position: "absolute",
    right: 21,
    width: WIDTH,
    transformOrigin: "bottom right",
  },
  ground: {
    borderRadius: RADIUS,
    borderCurve: "continuous",
    overflow: "hidden",
    paddingVertical: 8,
  },
  // Drawn by React Native, so it shows under glass, which has no layer of its own to cast one.
  lifted: {
    borderRadius: RADIUS,
    borderCurve: "continuous",
    boxShadow: "0 14 34 rgba(0, 0, 0, 0.2), 0 2 6 rgba(0, 0, 0, 0.08)",
  },
  edged: { borderWidth: StyleSheet.hairlineWidth },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 18,
  },
  symbol: { width: 24, height: 24 },
  rule: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 6,
    marginHorizontal: 18,
  },
});
