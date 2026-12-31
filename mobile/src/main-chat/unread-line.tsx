import type { ReactNode } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useCSSVariable } from "uniwind";
import { Text } from "../components/text";
import { DIVIDER_WORDS, type DividerLabel } from "./unread-divider";

/** A hairline that fades in from the outer edge, as each side of the line draws it. */
function Side({ flip, color }: { flip?: boolean; color: string }) {
  const id = flip ? "unread-right" : "unread-left";
  return (
    <View className="h-px flex-1">
      <Svg width="100%" height={1}>
        <Defs>
          <LinearGradient
            id={id}
            x1={flip ? "1" : "0"}
            y1="0"
            x2={flip ? "0" : "1"}
            y2="0"
          >
            <Stop offset={0} stopColor={color} stopOpacity={0} />
            <Stop offset={1} stopColor={color} stopOpacity={0.27} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height={1} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** A row of the transcript, under the unread line when `label` says it is the first unread; just the row otherwise. */
export function BelowUnreadLine({
  label,
  children,
}: {
  label?: DividerLabel;
  children: ReactNode;
}) {
  if (!label) return children;
  return (
    <View>
      <UnreadLine label={label} />
      {children}
    </View>
  );
}

/**
 * The line above the first thing the person hasn't read in a Bot's main chat: "New since you left" when they come back
 * to it, "New messages" when something arrived below while they were reading further up. It stays until they send
 * (`nextDivider`).
 *
 * The design's `.newInMain` at a phone's size: 12px/17px words in the soft text colour, a hairline either side fading
 * in from the edges, 12px between, 15px above and 12px below.
 */
export function UnreadLine({ label }: { label: DividerLabel }) {
  const words = DIVIDER_WORDS[label];
  const color = useCSSVariable("--color-muted") as string | undefined;
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={words}
      className="mt-[15px] mb-3 flex-row items-center gap-3"
    >
      {color ? <Side color={color} /> : <View className="flex-1" />}
      <Text className="font-medium text-[12px] leading-[17px] tracking-[0.06px] text-muted">
        {words}
      </Text>
      {color ? <Side flip color={color} /> : <View className="flex-1" />}
    </View>
  );
}
