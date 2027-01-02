import { Pressable, View } from "react-native";
import { BotOrb, Icon, Text } from "./components";
import { IconMessageRound } from "./icons";

/**
 * ONE THING A SEARCH FOUND, as the design's search draws a result on a phone (its `workRow` in `results`): a mark, the
 * name, and a line under it, in one row at least 48 tall. A Bot and a Bot's main chat are marked with the Bot's orb
 * (the design's `botMark`); any other conversation with the round speech bubble (its "Message01"). The name is 15 at
 * 510, the line under it 13 at 420 in the muted colour, 2 below; 12 between the mark and the words, 12 in from each
 * side, 9 above and below. The row says what it is and opens it; where it goes is the caller's.
 */
export function FoundRow({
  title,
  detail,
  bot,
  onPress,
}: {
  title: string;
  /** The line under the name: "Open chat" for a Bot, the words found or its Bot for a conversation. */
  detail?: string;
  /** The Bot whose orb marks the row: a Bot, or a Bot's main chat. Without one, the speech bubble. */
  bot?: { name: string; avatarSeed?: string | null; finish?: string | null };
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={detail || undefined}
      onPress={onPress}
      className="min-h-12 flex-row items-center gap-3 rounded-[3px] px-3 py-[9px] active:bg-fill"
    >
      <View className="size-[18px] items-center justify-center">
        {bot ? (
          <BotOrb
            seed={bot.avatarSeed ?? null}
            finish={bot.finish}
            name=""
            size={18}
          />
        ) : (
          <Icon
            icon={IconMessageRound}
            size={17}
            color="accent-muted"
            strokeWidth={1.5}
          />
        )}
      </View>
      <View className="min-w-0 flex-1">
        <Text
          numberOfLines={1}
          weight={510}
          className="text-[15px] leading-[22.5px]"
        >
          {title}
        </Text>
        {detail ? (
          <Text
            numberOfLines={1}
            tone="muted"
            weight={420}
            className="mt-0.5 text-[13px] leading-[18.2px]"
          >
            {detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
