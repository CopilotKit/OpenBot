import MenuView from "@expo/ui/community/menu";
import { Pressable, useWindowDimensions, View } from "react-native";
import { BotOrb } from "../components/bot-orb";
import { Icon } from "../components/icon";
import { Text } from "../components/text";
import { BackButton, BarGlyph } from "../hiding-header";
import { IconChevronDown, IconDots } from "../icons";
import { menuActions, type SubthreadMenuInput } from "../subthreads/menu";
import {
  type ChatMenuRowId,
  type ChatPlaceKind,
  chatMenuLabel,
  chatMenuRows,
} from "./chat-menu";

/** The design's narrow phone (its `max-width: 439px` rules) and its narrowest (`max-width: 379px`). */
const NARROW = 439;
const NARROWEST = 379;

type HeadedBot = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  /** The finish the Bot saved, drawn with its seed. */
  finish: string | null | undefined;
};

/**
 * The title of a Bot's main chat's bar, in the new design, at the bar's start after the way back: the Bot's 21px orb
 * and its name in 16px with a small chevron, the way to the Bot's settings ("{Bot} settings"), headed "Chat with {Bot}"
 * for a screen reader. The design's `#botDetails` at a phone's size: 44px high, 5px in, 8px between.
 *
 * On a phone 439pt wide or less the design gives the name two lines on a 1.16 line, 6px from the orb, so a normal name
 * reads in full and only a long one is cut, at the end of its second line; 379pt or less, at 15px.
 */
export function MainChatTitle({
  bot,
  onOpenSettings,
}: {
  bot: HeadedBot;
  onOpenSettings: () => void;
}) {
  const { width } = useWindowDimensions();
  const narrow = width <= NARROW;
  const narrowest = width <= NARROWEST;
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={`Chat with ${bot.name}`}
      className="min-w-0 shrink"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${bot.name} settings`}
        hitSlop={4}
        onPress={onOpenSettings}
        className={`min-h-11 flex-row items-center px-[5px] active:opacity-60 ${narrow ? "gap-1.5" : "gap-2"}`}
      >
        <BotOrb seed={bot.seed} finish={bot.finish} name={bot.name} size={21} />
        <Text
          numberOfLines={narrow ? 2 : 1}
          // The design's `#botDetails` on a phone: 590.
          weight={590}
          className={`shrink tracking-[-0.35px] ${narrowest ? "text-[15px] leading-[17.4px]" : narrow ? "text-[16px] leading-[18.56px]" : "text-[16px]"}`}
        >
          {bot.name}
        </Text>
        <Icon icon={IconChevronDown} size={13} color="accent-muted" />
      </Pressable>
    </View>
  );
}

/**
 * The title of a subthread's bar, at its start after the way back to its Bot: its title in 16px on a 1.23 line, up to
 * two lines, as its heading (the design's `#topicName` on a phone).
 */
export function SubthreadTitle({ title }: { title: string }) {
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={2}
      // The chat's heading weight in the design (its `#chatApp h2`): 610.
      weight={610}
      className="min-w-0 shrink px-[5px] text-[16px] leading-[20px] tracking-[-0.32px]"
    >
      {title}
    </Text>
  );
}

/**
 * "Back to {Bot}" at the start of a subthread's bar: the platform's own way back (iOS's glass chevron, Material's
 * arrow), named for where it goes, the Bot's main chat.
 */
export function BackToBot({
  botName,
  onPress,
}: {
  botName: string;
  onPress: () => void;
}) {
  return <BackButton label={`Back to ${botName}`} onPress={onPress} />;
}

/**
 * The more (...) button at the end of a conversation's bar (a main chat, a subthread, or any other): the system's own menu of the rows
 * ./chat-menu.ts allows, each with what it does.
 */
export function ChatMenu({
  kind,
  botName,
  addPeople,
  files = false,
  group = false,
  shared = false,
  subthread,
  onPress,
}: {
  /** It opens as a group: People in this group, in Add people's place. */
  group?: boolean;
  /** It opens as a shared conversation: no Participants. */
  shared?: boolean;
  kind: ChatPlaceKind;
  /** The Bot Back goes to; null where none of its Bots is the person's (./chat-menu.ts). */
  botName: string | null;
  addPeople: boolean;
  /** The server lists a conversation's files and links. */
  files?: boolean;
  /** In a subthread, what its own rows need to know of it. */
  subthread?: SubthreadMenuInput;
  onPress: (row: ChatMenuRowId) => void;
}) {
  const rows = chatMenuRows({
    kind,
    botName,
    addPeople,
    files,
    group,
    shared,
    ...(subthread ? { subthread } : {}),
  });
  return (
    <MenuView
      actions={menuActions(rows)}
      onPressAction={({ nativeEvent }) => {
        const row = rows.find((one) => one.id === nativeEvent.event);
        if (row) onPress(row.id);
      }}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={chatMenuLabel(kind)}
      >
        <BarGlyph>
          <Icon icon={IconDots} size={20} />
        </BarGlyph>
      </View>
    </MenuView>
  );
}
