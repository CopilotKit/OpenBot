import { View } from "react-native";
import type { approvalCard } from "./approval-words";
import { Text } from "./components";

/**
 * What a Bot's request to act would do, under its decision card's heading, as the web card shows it: a routine's Run
 * now stacked (what happens, then each label over its value), anything else as label and value side by side. One
 * drawing for a chat's approval and a shared conversation's, so the two never tell a request differently.
 */
export function ApprovalLines({
  card,
}: {
  card: ReturnType<typeof approvalCard>;
}) {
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
