import { SymbolView } from "expo-symbols";
import { Fragment } from "react";
import { Platform, Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { Text } from "../components";
import type { MenuItem } from "./menu";

/**
 * A menu's rows as a list on a sheet, for where the system menu can't be opened (All subthread options): each row its
 * symbol and words, the alert colour for Delete and Leave, a line between rows and a gap between groups, as the system
 * menu draws them.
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
  const danger = useCSSVariable("--color-danger") as string | undefined;
  const foreground = useCSSVariable("--color-foreground") as string | undefined;
  return (
    <View
      accessibilityLabel={label}
      className="overflow-hidden rounded-[10px] border border-border bg-surface"
    >
      {rows.map((row, index) => (
        <Fragment key={row.id}>
          {index > 0 && row.group !== rows[index - 1]?.group ? (
            <View className="h-2 bg-fill" />
          ) : index > 0 ? (
            <View
              className={
                Platform.OS === "ios"
                  ? "ml-11 h-px bg-border"
                  : "ml-3 h-px bg-border"
              }
            />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={row.title}
            onPress={() => onPress(row.id)}
            className="min-h-11 flex-row items-center gap-3 px-3 active:bg-fill"
          >
            {Platform.OS === "ios" ? (
              <SymbolView
                name={row.image}
                size={18}
                tintColor={row.destructive ? danger : foreground}
                style={{ width: 20, height: 20 }}
              />
            ) : null}
            <Text
              tone={row.destructive ? "danger" : "default"}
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
