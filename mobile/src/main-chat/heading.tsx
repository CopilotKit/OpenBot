import { Pressable, View } from "react-native";
import { BotOrb } from "../components/bot-orb";
import { Icon } from "../components/icon";
import { Text } from "../components/text";
import { IconArrowLeft, IconChevronDown } from "../icons";

type HeadedBot = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  /** The finish the Bot saved, drawn with its seed. */
  finish: string | null | undefined;
};

/**
 * The middle of a Bot's main chat's bar, in the new design: the Bot's 21px orb and its name in 16px with a small
 * chevron, the way to the Bot's settings ("{Bot} settings"), headed "Chat with {Bot}" for a screen reader. The design's
 * `#botDetails` at a phone's size: 44px high, 5px in, 8px between.
 */
export function MainChatTitle({
  bot,
  onOpenSettings,
}: {
  bot: HeadedBot;
  onOpenSettings: () => void;
}) {
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={`Chat with ${bot.name}`}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${bot.name} settings`}
        hitSlop={4}
        onPress={onOpenSettings}
        className="min-h-11 max-w-64 flex-row items-center gap-2 px-[5px] active:opacity-60"
      >
        <BotOrb seed={bot.seed} finish={bot.finish} name={bot.name} size={21} />
        <Text
          numberOfLines={1}
          className="shrink font-semibold text-[16px] tracking-[-0.35px]"
        >
          {bot.name}
        </Text>
        <Icon icon={IconChevronDown} size={13} color="accent-muted" />
      </Pressable>
    </View>
  );
}

/**
 * The middle of a subthread's bar: its title in 16px on a 1.3 line, up to two lines, as its heading. The way back to
 * its Bot is {@link BackToBot}, at the bar's start.
 */
export function SubthreadTitle({ title }: { title: string }) {
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={2}
      className="max-w-60 text-center font-semibold text-[16px] leading-[21px] tracking-[-0.32px]"
    >
      {title}
    </Text>
  );
}

/**
 * "Back to {Bot}" at the start of a subthread's bar: on a phone the arrow alone, 44px square, as the design's
 * `#backMain` draws it there. It leads to the Bot's main chat.
 */
export function BackToBot({
  botName,
  onPress,
}: {
  botName: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Back to ${botName}`}
      hitSlop={4}
      onPress={onPress}
      className="size-11 items-center justify-center rounded-full active:opacity-60"
    >
      <Icon icon={IconArrowLeft} size={20} />
    </Pressable>
  );
}
