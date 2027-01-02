import MenuView, { type MenuAction } from "@expo/ui/community/menu";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Icon, Text } from "../components";
import { IconChevronDown, IconDots, type TablerIcon } from "../icons";
import { useRedesignColors } from "../use-redesign-colors";
import { HIT } from "./bot-row";

/** What a group's options offer, in the design's order. */
export type GroupChoice = "edit" | "up" | "down" | "remove";

/**
 * A group's heading in the Bots tab (the design's phone group heading): the grip that moves the whole group where
 * there is more than one place to move it to, the name that folds and unfolds it (with its count while folded, and a
 * chevron that turns), and its options: Edit group, Move up, Move down, Remove group.
 *
 * The design's values: 44 tall; the name 14 at 510 (Inter's 500 here) with 9 between its parts, 5 after a grip and 14
 * without one; the count 13; the chevron 16, after the name where there is a grip and before it where there isn't; the
 * options 44 wide with a 20 glyph.
 */
export function GroupHeading({
  name,
  count,
  folded,
  grip,
  first,
  canMoveUp,
  canMoveDown,
  dropTarget,
  onToggle,
  onChoose,
}: {
  name: string;
  count: number;
  folded: boolean;
  /** The grip, with its gesture, where the group can move. */
  grip?: ReactNode;
  first?: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** A Bot held over it would join it: the heading lights in the held Bot's colour. */
  dropTarget?: string;
  onToggle: () => void;
  onChoose: (choice: GroupChoice) => void;
}) {
  const actions: MenuAction[] = [
    { id: "edit", title: "Edit group", image: "pencil" },
    ...(canMoveUp ? [{ id: "up", title: "Move up", image: "arrow.up" }] : []),
    ...(canMoveDown
      ? [{ id: "down", title: "Move down", image: "arrow.down" }]
      : []),
    {
      id: "danger",
      title: "",
      displayInline: true,
      subactions: [
        {
          id: "remove",
          title: "Remove group",
          image: "trash",
          attributes: { destructive: true },
        },
      ],
    },
  ] as MenuAction[];
  // The whole heading in the design's soft words where the new design's colours are; else the scheme's muted.
  const soft = useRedesignColors()?.soft;
  const glyph = (Glyph: TablerIcon, size: number) =>
    soft ? (
      <Glyph size={size} color={soft} strokeWidth={1.75} accessible={false} />
    ) : (
      <Icon icon={Glyph} size={size} color="accent-muted" />
    );
  const words = soft ? { style: { color: soft } } : { tone: "muted" as const };
  const chevron = (
    <View style={{ transform: [{ rotate: folded ? "-90deg" : "0deg" }] }}>
      {glyph(IconChevronDown, 16)}
    </View>
  );
  return (
    <View
      className="flex-row items-center rounded-[3px]"
      style={{
        height: HIT,
        marginTop: first ? 0 : 6,
        ...(dropTarget ? { backgroundColor: `${dropTarget}29` } : {}),
      }}
    >
      {grip}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint={`${count} ${count === 1 ? "bot" : "bots"}`}
        accessibilityState={{ expanded: !folded }}
        onPress={onToggle}
        className="h-full flex-1 flex-row items-center"
        style={{ paddingLeft: grip ? 5 : 14, gap: grip ? 5 : 9 }}
      >
        {grip ? null : chevron}
        <Text
          numberOfLines={1}
          {...words}
          className="shrink font-medium text-[14px] leading-[18px]"
        >
          {name}
        </Text>
        {folded ? (
          <Text {...words} className="text-[13px] leading-[16px]">
            {count}
          </Text>
        ) : null}
        {grip ? chevron : null}
      </Pressable>
      <MenuView
        title={name}
        actions={actions}
        onPressAction={({ nativeEvent }) =>
          onChoose(nativeEvent.event as GroupChoice)
        }
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={`Options for ${name}`}
          style={{ width: HIT, height: HIT }}
          className="items-center justify-center"
        >
          {glyph(IconDots, 20)}
        </View>
      </MenuView>
    </View>
  );
}
