import { View } from "react-native";
import { cn, Text } from "./components";
import { Icon } from "./components/icon";
import { IconArrowDown, IconUsers } from "./icons";
import {
  AFFECTED_EFFECTS,
  type SettingsAffected,
  type SettingsChange,
  type SettingsChangeRow,
} from "./shared-copy/tool-name";

/**
 * A settings change while it waits, as the web's approval card draws it (app/src/components/settings-tools/
 * settings-change-card.tsx `SettingsChangeRows`): its summary, each setting before over after (stacked, so a long
 * value wraps), and who it reaches, each person with what happens to them. The after is what would be, not yet what
 * is. A routine's Run now changes nothing, so its rows are drawn as values: what the run does and where it posts.
 * The rows and who it reaches are the web's (shared/approval-body.ts), read by ./approval-words.ts `approvalCard`.
 */
export function ChangeRows({
  change,
  rows,
  values,
}: {
  change: SettingsChange;
  rows: readonly SettingsChangeRow[];
  /** The rows are values with nothing before them. */
  values: boolean;
}) {
  return (
    <View className="gap-2">
      {change.summary ? (
        <Text className="text-sm leading-5">{change.summary}</Text>
      ) : null}
      {rows.length > 0 ? (
        <View className="overflow-hidden rounded-lg border border-border">
          {rows.map((row, index) => (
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
              {values ? (
                <Text className="text-sm leading-5">{row.after}</Text>
              ) : (
                <>
                  <Text
                    tone="muted"
                    className={cn(
                      "text-sm leading-5",
                      row.before !== null && "line-through",
                    )}
                  >
                    {row.before ?? "Not set"}
                  </Text>
                  <Icon icon={IconArrowDown} size={14} color="accent-muted" />
                  <Text className="font-medium text-sm leading-5">
                    {row.after ?? "Not set"}
                  </Text>
                </>
              )}
            </View>
          ))}
        </View>
      ) : null}
      {change.affected ? <Affected affected={change.affected} /> : null}
    </View>
  );
}

/** Who a change reaches: the sentence, then the people by name with what happens to each. */
function Affected({ affected }: { affected: string | SettingsAffected }) {
  const summary = typeof affected === "string" ? affected : affected.summary;
  const people = typeof affected === "string" ? [] : affected.people;
  const more =
    typeof affected === "string"
      ? 0
      : Math.max(0, affected.count - people.length);
  return (
    <View className="gap-2">
      <View className="flex-row items-start gap-1.5">
        <Icon icon={IconUsers} size={14} color="accent-muted" />
        <Text variant="caption" tone="muted" className="flex-1">
          {summary}
        </Text>
      </View>
      {people.length > 0 ? (
        <View className="gap-1.5">
          {people.map((person) => (
            <View
              key={person.email || person.name}
              className="flex-row items-center justify-between gap-3"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm leading-5">
                  {person.name}
                </Text>
                {person.email ? (
                  <Text numberOfLines={1} variant="caption" tone="muted">
                    {person.email}
                  </Text>
                ) : null}
              </View>
              {person.effect ? (
                <Text variant="caption" tone="muted" className="font-medium">
                  {AFFECTED_EFFECTS[person.effect]}
                </Text>
              ) : null}
            </View>
          ))}
          {more > 0 ? (
            <Text variant="caption" tone="muted">
              And {more} more {more === 1 ? "person" : "people"}.
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
