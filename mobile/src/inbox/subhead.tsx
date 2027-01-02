import { View } from "react-native";
import { cn, Text } from "../components";
import { useRedesignColors } from "../use-redesign-colors";

/**
 * A subhead in the list (Now, Today, Later, a day, and a tab's name over what a search found in it): 13, quiet, in
 * line with the rows' orbs (18 in), 16 above and 2 below as the design spaces it; Now with its 6-point dot.
 */
export function Subhead({
  text,
  now = false,
}: {
  text: string;
  now?: boolean | undefined;
}) {
  // The design's subhead colour where the new design's colours are; else the scheme's muted.
  const muted = useRedesignColors()?.["muted-foreground"];
  return (
    <View className="mx-[18px] mt-4 mb-0.5 min-h-5 flex-row items-center gap-2">
      {now ? <View className="size-1.5 rounded-full bg-warning" /> : null}
      <Text
        accessibilityRole="header"
        style={muted ? { color: muted } : undefined}
        className={cn("font-medium text-[13px]", !muted && "text-muted")}
      >
        {text}
      </Text>
    </View>
  );
}
