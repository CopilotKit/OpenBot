import MenuView from "@expo/ui/community/menu";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { cn, Icon, SweepRow, Text } from "../components";
import { MentionCount, mentionsLabel } from "../components/mention-count";
import {
  IconDotsVertical,
  IconInfoCircle,
  IconMessageFilled,
  IconPin,
  IconPinnedOff,
  IconPlayerPause,
  IconShieldCheckFilled,
  type TablerIcon,
} from "../icons";
import {
  endingFieldsOf,
  type MenuItem,
  menuActions,
  type RowMenuId,
  rowMenu,
} from "./menu";
import { type RowPaint, rowLook } from "./paint";
import { PeekMenu } from "./peek-menu";
import { ATTENTION_LABEL, type Attention, type ListRow } from "./sections";

export type { RowPaint };

/** Which section a row is drawn in. */
export type Group = "pinned" | "review" | "rest";

/** What a row's swipe and menu can do. Each acts on the row it was asked from. */
export type RowActions = {
  open: (row: ListRow) => void;
  togglePin: (row: ListRow) => void;
  /** All of a subthread's options: its own screen. */
  options: (row: ListRow) => void;
  /** Archive or unarchive, where the server keeps the person's own order. */
  archive?: (row: ListRow) => void;
  /** Move a pinned row up (-1) or down (1) among the pins shown. */
  shift: (row: ListRow, delta: -1 | 1) => void;
  /** Rename, offered to its owner. */
  rename?: (row: ListRow) => void;
  /** Delete and Leave, offered by the one rule every menu asks (`endingsOf` in ./menu.ts). */
  remove?: (row: ListRow) => void;
  leave?: (row: ListRow) => void;
};

/**
 * A row's menu, in the design's order (./menu.ts), with each item's action: the one list the row's options button,
 * its long press, a screen reader's actions and the long-press preview all draw.
 */
export function rowMenuFor({
  row,
  group,
  index,
  pins,
  canMove,
  actions,
}: {
  row: ListRow;
  group: Group;
  index: number;
  pins: number;
  canMove: boolean;
  actions: RowActions;
}): { items: MenuItem<RowMenuId>[]; pick: (id: string) => void } {
  const items = rowMenu({
    ...endingFieldsOf(row.conversation),
    does: {
      rename: Boolean(actions.rename),
      remove: Boolean(actions.remove),
      leave: Boolean(actions.leave),
    },
    pinned: row.pinned,
    archived: row.archived,
    sortable: group === "pinned" && canMove,
    index,
    pins,
    archive: Boolean(actions.archive),
  });
  const pick = (id: string) => {
    if (id === "open") actions.open(row);
    else if (id === "pin") actions.togglePin(row);
    else if (id === "rename") actions.rename?.(row);
    else if (id === "up") actions.shift(row, -1);
    else if (id === "down") actions.shift(row, 1);
    else if (id === "options") actions.options(row);
    else if (id === "archive") actions.archive?.(row);
    else if (id === "remove") actions.remove?.(row);
    else if (id === "leave") actions.leave?.(row);
  };
  return { items, pick };
}

/**
 * The mark a row waiting on the person carries, as the design draws each: a solid shield for an approval and a solid
 * speech bubble for a question (its ApprovalMark and ReplyMark), the outline info and pause glyphs for the rest.
 */
const ATTENTION_ICON: Record<Attention, TablerIcon> = {
  approval: IconShieldCheckFilled,
  input: IconMessageFilled,
  error: IconInfoCircle,
  offline: IconInfoCircle,
  paused: IconPlayerPause,
};

/**
 * ONE SUBTHREAD IN THE NEW DESIGN'S LIST, as the design draws the phone's row: its title on one line, at Home its Bot's
 * name (and what it waits on) under it, then what it's doing at the end: typing dots while a Bot works, the mark of
 * what it waits on, a dot in its Bot's colour while unread. A grip sorts a pin among the pins; the options button and a
 * long press open its menu, which holds everything the swipe does. A swipe to the left reveals Pin or Unpin, which
 * needs a tap.
 */
export function SubthreadListRow({
  row,
  group,
  index,
  pins,
  canMove,
  unread,
  mentions = 0,
  working,
  selected,
  botName,
  driverName,
  paint,
  actions,
  grip,
  peek,
}: {
  row: ListRow;
  group: Group;
  /** Its place among the pins shown, and how many are shown, for a pinned row. */
  index: number;
  pins: number;
  /** Whether this pin can be sorted: two or more pins shown. */
  canMove: boolean;
  unread: boolean;
  /** Messages that @mentioned the person since they last read it (`mentionsUnread`): a count in place of the dot. */
  mentions?: number;
  working: boolean;
  /** The one open beside the list on a big screen. */
  selected?: boolean;
  /** Its Bot's name, said at Home where every Bot's subthreads are listed together. */
  botName?: string;
  /** The Bot driving it, for a screen reader ("Growth Analyst is driving"); none when the person drives. */
  driverName?: string;
  paint?: RowPaint;
  actions: RowActions;
  /** The grip that sorts a pin, drawn at the row's start. */
  grip?: ReactNode;
  /** What holding the row shows above its menu, on iOS (./peek-card.tsx): its Bot, status and last message. */
  peek?: ReactNode;
}) {
  const pinned = row.pinned;
  const waits = row.attention && !row.later ? row.attention : undefined;
  const detail = waits ? ATTENTION_LABEL[waits] : "";
  const line = [
    botName ?? "",
    row.archived ? "Archived" : "",
    working && !waits ? "" : detail,
  ]
    .filter(Boolean)
    .join(" · ");
  const description = [
    driverName ? `${driverName} is driving` : "",
    detail,
    unread ? "Unread" : "",
    mentionsLabel(mentions),
    pinned ? "Pinned" : "",
    working ? "Working" : "",
  ]
    .filter(Boolean)
    .join(", ");
  const verb = pinned ? "Unpin" : "Pin";
  const { items, pick } = rowMenuFor({
    row,
    group,
    index,
    pins,
    canMove,
    actions,
  });
  const menu = menuActions(items);
  // Everything but Open, which the row's own press does.
  const a11yActions = items
    .filter((item) => item.id !== "open")
    .map((item) => ({ name: item.id, label: item.title }));
  const look = rowLook(paint, Boolean(selected));
  const body = (
    <View
      className={cn(
        "mb-0.5 flex-row items-center rounded-[3px]",
        look.fill ? "" : "bg-background",
      )}
      style={look.fill ? { backgroundColor: look.fill } : undefined}
    >
      {look.edge ? (
        <View
          pointerEvents="none"
          className="absolute inset-0 rounded-[3px] border"
          style={{ borderColor: look.edge }}
        />
      ) : null}
      {grip}
      <PeekMenu
        title={row.title}
        actions={menu}
        peek={peek}
        onPressAction={({ nativeEvent }) => pick(nativeEvent.event)}
        style={{ flex: 1, minWidth: 0 }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={row.title}
          accessibilityHint={description || undefined}
          accessibilityState={{ selected: Boolean(selected) }}
          accessibilityActions={a11yActions}
          onAccessibilityAction={({ nativeEvent }) =>
            pick(nativeEvent.actionName)
          }
          onPress={() => actions.open(row)}
          className={cn(
            "min-h-12 flex-row items-center gap-3 py-2.5 pr-[7px] active:bg-fill",
            grip ? "pl-0" : "pl-3",
          )}
        >
          <View className="min-w-0 flex-1">
            <Text
              numberOfLines={1}
              // The design's recent-chat title: 450, and 620 while unread or open.
              weight={unread || selected ? 620 : 450}
              className="text-[15px] leading-[22px] tracking-[-0.27px]"
            >
              {row.title}
            </Text>
            {line ? (
              <Text
                tone="muted"
                numberOfLines={1}
                className="mt-0.5 text-[13px] leading-[19px]"
              >
                {line}
              </Text>
            ) : null}
          </View>
          <View
            className="flex-row items-center gap-[7px]"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {working && !waits ? <WorkingMark /> : null}
            {waits ? (
              <TintedIcon icon={ATTENTION_ICON[waits]} color={look.mark} />
            ) : null}
            {mentions > 0 ? (
              <MentionCount count={mentions} />
            ) : unread ? (
              <View
                className={cn(
                  "size-[7px] rounded-full",
                  !look.mark && "bg-accent",
                )}
                style={look.mark ? { backgroundColor: look.mark } : undefined}
              />
            ) : null}
          </View>
        </Pressable>
      </PeekMenu>
      <MenuView
        title={row.title}
        actions={menu}
        onPressAction={({ nativeEvent }) => pick(nativeEvent.event)}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={`Options for ${row.title}`}
          className="size-11 items-center justify-center"
        >
          <Icon icon={IconDotsVertical} size={18} color="accent-muted" />
        </View>
      </MenuView>
    </View>
  );
  return (
    <SweepRow
      action={{
        title: verb,
        label: `${verb} ${row.title}`,
        icon: pinned ? IconPinnedOff : IconPin,
        onPress: () => actions.togglePin(row),
      }}
    >
      {body}
    </SweepRow>
  );
}

/** A Bot's mark on a row in its finish's colour, the one colour a row sets by style (src/bot-finish.ts). */
function TintedIcon({
  icon: Glyph,
  color,
}: {
  icon: TablerIcon;
  color?: string;
}) {
  if (!color) return <Icon icon={Glyph} size={15} color="accent-muted" />;
  return (
    <Glyph size={15} color={color} strokeWidth={1.75} accessible={false} />
  );
}

/** Three small dots while a Bot works in it. */
function WorkingMark() {
  return (
    <View className="flex-row items-center gap-0.5">
      <View className="size-[3px] rounded-full bg-muted" />
      <View className="size-[3px] rounded-full bg-muted" />
      <View className="size-[3px] rounded-full bg-muted" />
    </View>
  );
}
