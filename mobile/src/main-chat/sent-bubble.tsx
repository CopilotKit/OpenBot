import { createContext, memo, useContext } from "react";
import { View } from "react-native";
import { cn } from "../components/cn";
import { MentionWords } from "../components/mention-words";
import { Message } from "../components/message";
import { Text } from "../components/text";
import type { ChatPaint } from "./paint";

/**
 * What the person sent, in the new design: the design's `.outgoing` at a phone's size, a 24px-round bubble in the
 * Bot's sent colour (its finish's `message`), 11px by 16px inside, as wide as 92% of the column, in 16px words on a
 * 1.55 line. Without the Bot's paint yet, the scheme's quiet fill. Every Bot it tags is the design's chip
 * (../components/mention-words.tsx).
 */
export const SentBubble = memo(function SentBubble({
  text,
  paint,
  pending,
}: {
  text: string;
  paint?: ChatPaint;
  pending?: boolean;
}) {
  return (
    <View
      className={cn(
        "max-w-[92%] self-end rounded-3xl px-4 py-[11px]",
        !paint && "bg-fill",
        pending && "opacity-60",
      )}
      style={paint ? { backgroundColor: paint.message } : undefined}
    >
      <Text selectable className="text-[16px] leading-[24.8px]">
        <MentionWords text={text} />
      </Text>
    </View>
  );
});

/**
 * Whether the conversation shows the new design, and the chat Bot's paint: null while it doesn't (today's bubbles).
 * The conversation screen gives it around its transcript.
 */
export const SentLook = createContext<{ paint?: ChatPaint } | null>(null);

/** One message the person sent: the new design's bubble where the screen shows it, else today's. */
export function SentLine({
  text,
  pending,
}: {
  text: string;
  pending?: boolean;
}) {
  const look = useContext(SentLook);
  if (!look) return <Message from="person" text={text} pending={pending} />;
  return <SentBubble text={text} paint={look.paint} pending={pending} />;
}
