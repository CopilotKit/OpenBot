import { View } from "react-native";
import { BotOrb } from "../components/bot-orb";
import { Text } from "../components/text";
import { type SendScope, sendScopeWords } from "./send-scope";

export type ScopeBot = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  /** The finish the Bot saved, drawn with its seed. */
  finish: string | null | undefined;
};

/**
 * The line at the top of the message box that says what Send will do with the Bots tagged in it: start a subthread
 * with them (in a main chat), add them to this subthread, or message them. Hidden while nothing is tagged.
 *
 * The design's `#scopeDraft` and `.scopeLine`: 2px 10px 6px around a 24px line of 12px muted words, the tagged Bots'
 * 16px orbs first, the words cut short rather than wrapped.
 */
export function ScopeLine({
  scope,
  bots,
}: {
  scope: SendScope;
  bots: ReadonlyMap<string, ScopeBot>;
}) {
  const words = sendScopeWords(scope, (id) => bots.get(id)?.name ?? "");
  return (
    <View
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={words}
      className="px-2.5 pt-0.5 pb-1.5"
    >
      <View className="h-6 min-w-0 flex-row items-center gap-1.5">
        <View className="shrink-0 flex-row">
          {scope.botIds.map((id, index) => {
            const bot = bots.get(id);
            return bot ? (
              <View key={id} className={index > 0 ? "-ml-1" : undefined}>
                <BotOrb
                  seed={bot.seed}
                  finish={bot.finish}
                  name={bot.name}
                  size={16}
                />
              </View>
            ) : null;
          })}
        </View>
        <Text
          numberOfLines={1}
          className="min-w-0 shrink text-[12px] leading-[21px] text-muted"
        >
          {words}
        </Text>
      </View>
    </View>
  );
}
