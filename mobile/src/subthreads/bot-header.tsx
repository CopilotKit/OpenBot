import { Pressable, View } from "react-native";
import { BotOrb, Icon, Text } from "../components";
import { IconAdjustmentsHorizontal, IconPlus } from "../icons";

/** The Bot a list of one Bot's subthreads belongs to: drawn in the finish it saved, with its seed. */
export type HeaderBot = {
  id: string;
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/**
 * THE TOP OF ONE BOT'S SUBTHREADS, as the design's phone list draws it when it shows one Bot (its `chatSpot`): first
 * "Chat with {Bot}", which opens the Bot's main chat, with the sliders beside it that open the Bot's settings without
 * opening the chat; then New subthread, a blank subthread with that Bot. Each is 44 points tall, in 15 points.
 *
 * It says what each opens and nothing more; where each goes is the caller's (`onChat`, `onSettings`, `onNew`).
 */
export function BotSubthreadsHeader({
  bot,
  onChat,
  onSettings,
  onNew,
}: {
  bot: HeaderBot;
  onChat: () => void;
  onSettings: () => void;
  onNew: () => void;
}) {
  return (
    <View className="mt-1 mb-[9px]">
      <View className="flex-row items-center gap-[5px]">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Chat with ${bot.name}`}
          onPress={onChat}
          className="h-11 min-w-0 flex-1 flex-row items-center gap-2.5 rounded-[3px] px-2.5 active:bg-fill"
        >
          <BotOrb
            seed={bot.avatarSeed ?? null}
            finish={bot.finish}
            name=""
            size={24}
          />
          <Text
            numberOfLines={1}
            weight={575}
            className="min-w-0 shrink text-[15px] leading-5 tracking-[-0.27px]"
          >
            {`Chat with ${bot.name}`}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${bot.name} settings`}
          onPress={onSettings}
          className="size-11 items-center justify-center rounded-[3px] active:bg-fill"
        >
          <Icon
            icon={IconAdjustmentsHorizontal}
            size={18}
            color="accent-muted"
          />
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="New subthread"
        onPress={onNew}
        className="mt-[3px] h-11 flex-row items-center gap-[13px] rounded-[3px] px-[13px] active:bg-fill"
      >
        <Icon icon={IconPlus} size={18} color="accent-muted" />
        <Text weight={500} className="text-[15px] leading-5 tracking-[-0.26px]">
          New subthread
        </Text>
      </Pressable>
    </View>
  );
}
