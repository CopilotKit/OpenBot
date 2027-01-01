import { useWindowDimensions, View } from "react-native";
import { BotOrb, Icon, Text } from "../components";
import { IconArrowUpRight } from "../icons";
import type { Peek } from "./peek";

/** The Bot a preview names, drawn in the finish it saved. */
export type PeekBot = {
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/**
 * WHAT HOLDING A SUBTHREAD'S ROW SHOWS ABOVE ITS MENU, as the design's phone preview draws it: its Bot's orb and name
 * with the status at the end, then its title (two lines at most) and the start of its last message (three), with the
 * arrow the design draws beside them. iOS draws it in its own preview card above the menu, whose first item opens the
 * subthread.
 */
export function SubthreadPeek({ peek, bot }: { peek: Peek; bot?: PeekBot }) {
  // The card's width: the phone's, less the system's margins, and no wider than a phone's on an iPad.
  const { width } = useWindowDimensions();
  return (
    <View
      className="bg-background px-4 pt-3.5 pb-4"
      style={{ width: Math.min(width - 32, 400) }}
    >
      <View className="h-8 flex-row items-center gap-[9px]">
        {bot ? (
          <BotOrb
            seed={bot.avatarSeed ?? null}
            finish={bot.finish}
            name=""
            size={22}
          />
        ) : null}
        <Text
          numberOfLines={1}
          weight={560}
          className="min-w-0 flex-1 text-[15px] leading-5"
        >
          {bot?.name ?? ""}
        </Text>
        {peek.status ? (
          <Text
            tone="muted"
            weight={440}
            numberOfLines={1}
            className="ml-1.5 text-[13px] leading-[18px]"
          >
            {peek.status}
          </Text>
        ) : null}
      </View>
      <View className="mt-2 flex-row items-start gap-3">
        <View className="min-w-0 flex-1">
          <Text
            numberOfLines={2}
            weight={585}
            className="text-[18px] leading-[26px] tracking-[-0.45px]"
          >
            {peek.title}
          </Text>
          {peek.text ? (
            <Text
              tone="muted"
              numberOfLines={3}
              weight={425}
              className="mt-1.5 text-[15px] leading-[21px]"
            >
              {peek.text}
            </Text>
          ) : null}
        </View>
        <View className="mt-[3px]">
          <Icon icon={IconArrowUpRight} size={19} color="accent-muted" />
        </View>
      </View>
    </View>
  );
}
