import { Button } from "heroui-native/button";
import { useState } from "react";
import { View } from "react-native";
import type { approvalCard } from "./approval-words";
import { Text } from "./components";

/** How many lines of a share's text show before Show all, about the web card's few lines. */
const SHARE_LINES = 6;

/**
 * What a share would send, whole, as the web card shows it (app/src/components/approvals/share-details.tsx): a few
 * lines in a quiet box, then Show all to read the rest in place. Never its fields ("Preview", "Audience",
 * "Recipients"): the sentence above already says who reads it. The person allows only text they could read in full.
 */
export function ShareText({
  text,
  forBot = false,
}: {
  text: string;
  /** Instructions for another person's Bot: the caption says what they are, and they show on Show the instructions. */
  forBot?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const [shown, setShown] = useState(!forBot);
  if (!shown)
    return (
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        accessibilityState={{ expanded: false }}
        onPress={() => setShown(true)}
      >
        Show the instructions
      </Button>
    );
  return (
    <View className="gap-1">
      <View className="rounded-lg bg-muted px-3 py-2">
        <Text
          accessibilityLabel="What it would send"
          className="text-sm leading-5"
          numberOfLines={open ? undefined : SHARE_LINES}
          onTextLayout={(event) => {
            if (!open && event.nativeEvent.lines.length >= SHARE_LINES)
              setLong(true);
          }}
        >
          {text}
        </Text>
      </View>
      {long ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </View>
  );
}

/**
 * What a Bot's request to act would do, under its decision card's heading, as the web card shows it: a routine's Run
 * now stacked (what happens, then each label over its value), a share as the text it sends, anything else as label
 * and value side by side. One drawing for a chat's approval and a shared conversation's, so the two never tell a
 * request differently.
 */
export function ApprovalLines({
  card,
}: {
  card: ReturnType<typeof approvalCard>;
}) {
  if (card.text)
    return <ShareText text={card.text} forBot={card.forBot === true} />;
  if (card.stacked)
    return (
      <View className="gap-2">
        {card.lead ? (
          <Text className="text-sm leading-5">{card.lead}</Text>
        ) : null}
        {card.lines.map((line) => (
          <View key={line.label} className="gap-0.5">
            <Text variant="caption" tone="muted">
              {line.label}
            </Text>
            <Text className="text-sm leading-5">{line.value}</Text>
          </View>
        ))}
      </View>
    );
  if (!card.lines.length) return null;
  return (
    <View className="gap-1">
      {card.lines.map((line) => (
        <View key={line.label} className="flex-row gap-3">
          <Text tone="muted" className="w-20 text-sm leading-5">
            {line.label}
          </Text>
          <Text className="flex-1 text-sm leading-5">{line.value}</Text>
        </View>
      ))}
    </View>
  );
}
