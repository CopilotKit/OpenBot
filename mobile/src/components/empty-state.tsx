import type { ReactNode } from "react";
import { View } from "react-native";
import type { TablerIcon } from "../icons";
import { Icon } from "./icon";
import { Text } from "./text";

/**
 * What a list shows while it has nothing in it: what will appear, and how to make it appear
 * ("No chats yet. Start one with the + button.").
 *
 * It stands in the middle of what the person sees, as the phone's own empty lists do: it takes the room its
 * screen has left (`Screen` and `ScrollScreen` are as tall as what no bar covers) and centers in it, a little
 * above the middle, where the eye puts the center. Under a page's own top (a Bot's name and tabs) it centers
 * in what is left below. Nothing is drawn around it: its glyph, its name, one or two lines, and one button
 * when the way on is here.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: TablerIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <View className="grow items-center justify-center px-8 pt-6 pb-16">
      {icon ? (
        <View className="pb-4">
          <Icon icon={icon} size={34} color="accent-muted" strokeWidth={1.5} />
        </View>
      ) : null}
      <View className="max-w-72 items-center gap-1.5">
        <Text variant="heading" className="text-center">
          {title}
        </Text>
        {description ? (
          <Text
            tone="muted"
            // Android: lines of about the same length, so no last word is left on a line of its own.
            textBreakStrategy="balanced"
            className="text-center text-[15px] leading-[21px]"
          >
            {description}
          </Text>
        ) : null}
      </View>
      {action ? (
        <View className="items-center self-stretch pt-5">{action}</View>
      ) : null}
    </View>
  );
}
