import { createContext, useContext } from "react";
import { Alert, Pressable, View } from "react-native";
import { IconUserCircle } from "../icons";
import { openConversationWith } from "../open-conversation";
import { tokenParts } from "../shared-copy/mention-words";
import { BotOrb } from "./bot-orb";
import { Icon } from "./icon";
import { Text } from "./text";

/** Someone a person's message can tag: a Bot, drawn with its own orb, or a person, with the person mark. */
export type Mentionable = {
  id: string;
  name: string;
  bot?: { seed: string | null; finish?: string | null };
};

/**
 * Whom the messages on this screen can tag: the Bots the person can use, in a Bot's main chat and its subthreads; the
 * people and Bots in it, in a group. None (the default): every tag stays words, as on a screen that knows no names.
 */
export const MentionableContext = createContext<readonly Mentionable[]>([]);

/**
 * A person's words with every name they tag drawn as the design's chip (`.tagText`), by the one rule the web uses
 * (shared/mention-words.ts): a Bot picked from the @ list by its id, one typed by its name. A pill on the bubble, the
 * 16px orb (or the person mark), then the name at 545, sitting on the words' line. Goes inside the bubble's own Text;
 * the words around each chip are the message's own, untouched. A Bot's chip opens that Bot, as the web's does.
 */
export function MentionWords({ text }: { text: string }) {
  const mentionable = useContext(MentionableContext);
  return tokenParts(text, mentionable).map((part, index) =>
    "target" in part ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts never reorder, and a name can repeat.
      <MentionChip key={index} who={part.target} />
    ) : (
      part.text
    ),
  );
}

function MentionChip({ who }: { who: Mentionable }) {
  const chip = (
    <View
      accessible={!who.bot}
      accessibilityLabel={`@${who.name}`}
      testID="mention-chip"
      className="translate-y-[3px] flex-row items-center gap-[5px] rounded-full bg-background/75 py-[3px] pl-1 pr-[9px] dark:bg-foreground/10"
    >
      {who.bot ? (
        <BotOrb
          seed={who.bot.seed}
          finish={who.bot.finish}
          name={who.name}
          size={16}
        />
      ) : (
        <Icon icon={IconUserCircle} size={16} color="accent-muted" />
      )}
      <Text weight={545} className="text-[14px] leading-[18px]">
        {who.name}
      </Text>
    </View>
  );
  if (!who.bot) return chip;
  return (
    <Pressable
      accessibilityLabel={`Open ${who.name}`}
      accessibilityRole="button"
      // Another person's Bot, tagged in a shared conversation, isn't one to open: said, never silent.
      onPress={() =>
        void openConversationWith(who.id).catch(() =>
          Alert.alert(`Couldn't open ${who.name}.`),
        )
      }
    >
      {chip}
    </Pressable>
  );
}
