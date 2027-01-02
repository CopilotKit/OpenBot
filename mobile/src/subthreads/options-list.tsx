import { SymbolView } from "expo-symbols";
import { Fragment } from "react";
import { Platform, Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { Text } from "../components";
import { useRedesignColors } from "../use-redesign-colors";
import type { MenuItem } from "./menu";

/**
 * A menu's rows as a list on a sheet, for where the system menu can't be opened (All subthread options), as the
 * design's phone sheet draws them (chatopts-phone): plain rows on the sheet, each its symbol and words, with one thin
 * rule between groups and nothing between the rows of a group; no card, no edge and no band. The last row, Delete or
 * Leave, is in the design's `alert` colour, its symbol too; outside the new design that is the scheme's `destructive`.
 *
 * The rule is a separator for a screen reader too (`role="separator"`), so the groups are read as the design draws
 * them. As the platforms' own menus do it: Apple's menus split groups with a separator, and Material uses a divider to
 * group, never between every item.
 *
 * FOUND (1.5, Jan 2027): this sheet was a bordered card with grey bands between its groups and a red last row, where
 * the design has plain rows, one rule and an orange Delete.
 */
export function OptionsList<Id extends string>({
  label,
  rows,
  onPress,
}: {
  label: string;
  rows: readonly MenuItem<Id>[];
  onPress: (id: Id) => void;
}) {
  const redesign = useRedesignColors();
  const danger = useCSSVariable("--color-danger") as string | undefined;
  const foreground = useCSSVariable("--color-foreground") as string | undefined;
  // The design's alert where it is on, else the scheme's danger (its `destructive`).
  const alert = redesign?.alert ?? danger;
  return (
    <View accessibilityLabel={label}>
      {rows.map((row, index) => (
        <Fragment key={row.id}>
          {index > 0 && row.group !== rows[index - 1]?.group ? (
            <View role="separator" className="mx-3 my-1.5 h-px bg-border" />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={row.title}
            onPress={() => onPress(row.id)}
            className="min-h-[50px] flex-row items-center gap-3 rounded-[3px] px-3 py-2.5 active:bg-fill"
          >
            {Platform.OS === "ios" ? (
              <SymbolView
                name={row.image}
                size={18}
                tintColor={row.destructive ? alert : foreground}
                style={{ width: 20, height: 20 }}
              />
            ) : null}
            <Text
              weight={510}
              tone={row.destructive && !redesign ? "danger" : "default"}
              style={row.destructive && redesign ? { color: alert } : undefined}
              className="flex-1 text-[15px]"
            >
              {row.title}
            </Text>
          </Pressable>
        </Fragment>
      ))}
    </View>
  );
}
