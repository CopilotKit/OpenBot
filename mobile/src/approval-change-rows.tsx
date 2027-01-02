import { View } from "react-native";
import type { ApprovalChange } from "./approval-words";
import { cn, Text } from "./components";

/**
 * A settings change while it waits: its summary, each setting before over after (stacked, so a long
 * value wraps), and who it reaches. The after is what would be, not yet what is. A routine's Run now
 * changes nothing, so its rows are drawn as values: what the run does and where it posts. Drawn on Tasks
 * (app/approvals.tsx) and in an Inbox row's review (./inbox/review.tsx).
 */
export function ChangeRows({ change }: { change: ApprovalChange }) {
  return (
    <View className="gap-2">
      {change.summary ? <Text>{change.summary}</Text> : null}
      {change.rows.length > 0 ? (
        <View className="overflow-hidden rounded-md border border-border">
          {change.rows.map((row, index) => (
            <View
              key={row.label}
              className={cn(
                "gap-1 px-3 py-2.5",
                index > 0 && "border-t border-border",
              )}
            >
              <Text variant="caption" tone="muted">
                {row.label}
              </Text>
              {change.values ? (
                <Text>{row.after}</Text>
              ) : (
                <>
                  <Text
                    tone="muted"
                    className={cn(row.before !== null && "line-through")}
                  >
                    {row.before ?? "Not set"}
                  </Text>
                  <Text accessible={false} tone="muted">
                    ↓
                  </Text>
                  <Text className="font-semibold">
                    {row.after ?? "Not set"}
                  </Text>
                </>
              )}
            </View>
          ))}
        </View>
      ) : null}
      {change.affected ? (
        <View className="gap-0.5">
          <Text variant="caption" tone="muted">
            {change.affected.summary}
          </Text>
          {change.affected.people.length > 0 ? (
            <Text className="text-sm">
              {change.affected.people.join(", ")}
              {change.affected.more > 0
                ? ` and ${change.affected.more} more`
                : ""}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
