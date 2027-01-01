import { View } from "react-native";
import { Text } from "./text";

/**
 * How many messages @mentioned the person since they last read a conversation (shared-copy/unread.ts,
 * `mentionsUnread`), drawn at a row's end: only a mention gets a count, any other unread message makes the row bold.
 * 99+ past 99. Neutral, foreground on background, so it reads the same on every Bot's row and in both themes.
 */
export function MentionCount({ count }: { count: number }) {
  if (count < 1) return null;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="h-[18px] min-w-[18px] items-center justify-center rounded-full bg-foreground px-[5px]"
    >
      <Text className="font-semibold text-[11px] text-background leading-[14px]">
        {count > 99 ? "99+" : String(count)}
      </Text>
    </View>
  );
}

/** What a screen reader says for the count: "2 mentions", or nothing. */
export function mentionsLabel(count: number): string {
  if (count < 1) return "";
  return count === 1 ? "1 mention" : `${count > 99 ? "99+" : count} mentions`;
}
