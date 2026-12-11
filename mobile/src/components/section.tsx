import type { ReactNode } from "react";
import { View } from "react-native";
import { cn } from "./cn";
import { Text } from "./text";

/**
 * A titled group on a page: a small label over what it holds, as a date heads the conversations
 * from that day. The label is quiet: the content is what a person reads.
 */
export function Section({
  title,
  leading,
  action,
  children,
}: {
  title?: string;
  /** What stands before the label: the orb of the Bot a group is for. */
  leading?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View className="gap-2">
      {title || action ? (
        <SectionHeading title={title} leading={leading} action={action} />
      ) : null}
      {children}
    </View>
  );
}

/**
 * A {@link Section}'s label on its own, also a virtualized list's section header (`ScreenSectionList`), where what the
 * section holds are the list's items: there `first` says whether it is the list's first section, which the page's
 * top already spaces, and the room a `Section` puts between groups and under its label comes with it.
 */
export function SectionHeading({
  title,
  leading,
  action,
  first,
}: {
  title?: string;
  leading?: ReactNode;
  action?: ReactNode;
  /** In a list: true for its first section, false for the rest. Left out in a `Section`, which spaces it. */
  first?: boolean;
}) {
  return (
    <View
      className={cn(
        "flex-row items-center justify-between px-1",
        first === true && "pb-2",
        first === false && "pt-6 pb-2",
      )}
    >
      {title ? (
        <View className="flex-1 flex-row items-center gap-1.5">
          {leading}
          <Text
            variant="caption"
            tone="muted"
            accessibilityRole="header"
            numberOfLines={1}
            className="flex-1 font-medium"
          >
            {title}
          </Text>
        </View>
      ) : null}
      {action}
    </View>
  );
}
