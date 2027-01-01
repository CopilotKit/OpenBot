import MenuView, {
  type MenuAction,
  type MenuComponentRef,
} from "@expo/ui/community/menu";
import { type ReactNode, useRef, useState } from "react";
import type { ViewStyle } from "react-native";
import { Platform, Pressable, useColorScheme, View } from "react-native";
import Animated, { type AnimatedStyle } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { finishOf, finishPaint } from "../bot-finish";
import { BotOrb, Icon, Text } from "../components";
import { IconGripVertical, IconMessageRound, IconPin } from "../icons";
import { INBOX_WORDS } from "../shared-copy/inbox-words";
import { HIT, ORB, ROW_MIN } from "./row-geometry";

/**
 * A Bot in the Bots tab, in the new design (the handoff's phone "bots" scene and ios/iosBots): the grip that sorts it,
 * its orb in its finish with the mark that says it needs the person, its name, a line under it ("Needs your input"
 * where a request waits on them, else what the Bot does), a pin where it is pinned (the design's row draws one for a
 * pinned Bot), and the round button that opens its subthreads. The row itself opens the Bot.
 *
 * The design's values, at 390 points wide: a row at least 70 tall; the grip and the chat button 44 square, the grip's
 * place kept where no grip shows so every orb lines up; the orb 34 with 14 between it and the name (16 with a mark);
 * the name 16 at 560 (Inter's 600 here: the phone has Inter's static cuts only), the line under it 13 at 1.4, 3
 * below; the mark 12 square, 10 out and 9 up from the orb's corner, in the Bot's own colour.
 */
export { HIT, ORB, ROW_MIN };

/** The Bot as the row draws it, from listBots. */
export type RowBot = {
  id: string;
  name: string;
  title?: string | null;
  avatarSeed?: string | null;
  finish?: string | null;
};

/** The mark on a Bot's orb that says it waits on the person: the design's reply mark, filled in the Bot's colour. */
export function NeedsYouMark({ color }: { color: string }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        width: 12,
        height: 12,
        right: -10,
        top: -9,
      }}
    >
      <Svg width={12} height={12} viewBox="0 0 24 24">
        <Path
          fill={color}
          d="M12 18.0012H15C18.2998 18.0012 19.9497 18.0012 20.9749 16.9761C22 15.951 22 14.3011 22 11.0012V9.50122C22 6.20139 22 4.55147 20.9749 3.52635C19.9497 2.50122 18.2998 2.50122 15 2.50122H9C5.70017 2.50122 4.05025 2.50122 3.02513 3.52635C2 4.55147 2 6.20139 2 9.50122V14.0012C2 14.4656 2 14.6978 2.02201 14.8931C2.20484 16.5158 3.48545 17.7964 5.10812 17.9792C5.30344 18.0012 5.53563 18.0012 6 18.0012V20.0819C6 20.9044 6 21.3157 6.26407 21.457C6.52814 21.5983 6.87033 21.3702 7.5547 20.914L12 18.0012Z"
        />
      </Svg>
    </View>
  );
}

/** The grip's glyph, 16 in a 44 square, in the quieter text colour. */
export function GripGlyph() {
  return (
    <View
      style={{ width: HIT, height: HIT }}
      className="items-center justify-center"
    >
      <Icon icon={IconGripVertical} size={16} color="accent-muted" />
    </View>
  );
}

export function BotRow({
  bot,
  needsYou,
  pinned,
  grip,
  onOpen,
  onChat,
  hintsHidden,
  orbStyle,
  restStyle,
  menu,
}: {
  bot: RowBot;
  /** A request waits on the person: the line says so and the orb carries the mark. */
  needsYou: boolean;
  pinned: boolean;
  /** The grip, with its gesture, or nothing where the order can't change (an older server, a search). */
  grip?: ReactNode;
  onOpen: () => void;
  onChat: () => void;
  /** While the row is lifted, only its orb shows. */
  hintsHidden?: boolean;
  orbStyle?: AnimatedStyle<ViewStyle>;
  restStyle?: AnimatedStyle<ViewStyle>;
  /**
   * The row's menu, opened by holding the row (iOS's context menu, Android's dropdown); each choice is also a
   * screen reader action on the row.
   */
  menu?: { actions: MenuAction[]; onPick: (id: string) => void };
}) {
  const scheme = useColorScheme();
  const menuRef = useRef<MenuComponentRef>(null);
  const [width, setWidth] = useState(0);
  const paint = finishPaint(finishOf(bot)?.finish, scheme);
  const line = needsYou ? INBOX_WORDS.input : bot.title?.trim() || "";
  const choices = (menu?.actions ?? []).flatMap((action) =>
    action.subactions?.length ? action.subactions : [action],
  );
  const body = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[bot.name, line, pinned ? "Pinned" : ""]
        .filter(Boolean)
        .join(", ")}
      accessibilityActions={choices
        .filter((choice) => choice.id && !choice.attributes?.hidden)
        .map((choice) => ({
          name: choice.id as string,
          label: choice.title,
        }))}
      onAccessibilityAction={(event) =>
        menu?.onPick(event.nativeEvent.actionName)
      }
      // Android's dropdown opens from here: the row's own press would otherwise take the hold.
      onLongPress={
        menu && Platform.OS === "android"
          ? () => menuRef.current?.show()
          : undefined
      }
      onPress={onOpen}
      className="shrink grow flex-row items-center rounded-[3px] active:bg-fill"
      style={{
        minHeight: ROW_MIN,
        paddingVertical: 11,
        paddingRight: 6,
        gap: needsYou ? 16 : 14,
      }}
    >
      <Animated.View style={[{ width: ORB, height: ORB }, orbStyle]}>
        <BotOrb
          seed={bot.avatarSeed ?? null}
          finish={bot.finish}
          name={bot.name}
          size={ORB}
        />
        {needsYou && !hintsHidden ? <NeedsYouMark color={paint.badge} /> : null}
      </Animated.View>
      <Animated.View
        style={[{ flex: 1, minWidth: 0 }, restStyle]}
        className="flex-row items-center gap-2"
      >
        <View className="min-w-0 flex-1">
          <Text
            numberOfLines={1}
            // The design's Bot name on a phone row: 560.
            weight={560}
            className="text-[16px] leading-[24px]"
          >
            {bot.name}
          </Text>
          {line ? (
            <Text
              numberOfLines={1}
              tone="muted"
              className="mt-[3px] text-[13px] leading-[18.2px]"
            >
              {line}
            </Text>
          ) : null}
        </View>
        {pinned ? <Icon icon={IconPin} size={15} color="accent-muted" /> : null}
      </Animated.View>
    </Pressable>
  );
  return (
    <View className="flex-row items-center" style={{ minHeight: ROW_MIN }}>
      {/* The grip's place stays where no grip shows, so this row's orb lines up with every other row's. */}
      {grip ?? <View style={{ width: HIT }} />}
      {menu ? (
        <View
          className="flex-1"
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        >
          <MenuView
            ref={menuRef}
            title={bot.name}
            actions={menu.actions}
            shouldOpenOnLongPress
            onPressAction={({ nativeEvent }) => menu.onPick(nativeEvent.event)}
          >
            {/* The menu sizes itself to what it holds, so the row says its own width. */}
            <View style={width ? { width } : undefined}>{body}</View>
          </MenuView>
        </View>
      ) : (
        body
      )}
      <Animated.View style={restStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Subthreads for ${bot.name}`}
          onPress={onChat}
          hitSlop={4}
          style={{ width: HIT, height: HIT }}
          className="items-center justify-center rounded-full active:bg-fill"
        >
          {/* The design's round bubble with two lines, 20 at its 1.5 line, as it draws it on each row. */}
          <Icon
            icon={IconMessageRound}
            size={20}
            color="accent-muted"
            strokeWidth={1.5}
          />
        </Pressable>
      </Animated.View>
    </View>
  );
}
