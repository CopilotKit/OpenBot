import { Popover, type PopoverTriggerRef } from "heroui-native/popover";
import { useRef } from "react";
import { Pressable, View } from "react-native";
import { IconPin, IconPinnedOff } from "../icons";
import { BotOrb } from "./bot-orb";
import { cn } from "./cn";
import { Icon } from "./icon";
import { MentionCount, mentionsLabel } from "./mention-count";
import { Text } from "./text";

export type ConversationRowBot = {
  id: string;
  name: string;
  seed: string | null;
  /** The finish somebody chose for the Bot, drawn with its seed. */
  finish: string | null | undefined;
};

/**
 * A conversation in a list: the Bot it is with, as its orb, the Bots' names, the conversation's
 * name, and the last thing said in it. A conversation with something new reads in a heavier
 * weight, and no color.
 */
export function ConversationRow({
  name,
  bots,
  lastMessage,
  when,
  unread,
  mentions = 0,
  working,
  selected,
  pinned,
  onSetPinned,
  onPress,
}: {
  name: string;
  bots: ConversationRowBot[];
  lastMessage?: string | null;
  when?: string;
  unread?: boolean;
  /** Messages that @mentioned the person since they last read it (`mentionsUnread`), drawn as a count. */
  mentions?: number;
  working?: boolean;
  /** The one open beside the list (iPhone Duo open), marked as the web app's sidebar marks its row. */
  selected?: boolean;
  pinned?: boolean;
  onSetPinned?: (pinned: boolean) => void;
  onPress: () => void;
}) {
  const lead = bots[0];
  const pinLabel = pinned ? "Unpin chat" : "Pin chat";
  const trigger = useRef<PopoverTriggerRef>(null);
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}${pinned ? ", pinned" : ""}${unread ? ", new messages" : ""}${mentions > 0 ? `, ${mentionsLabel(mentions)}` : ""}`}
      accessibilityActions={
        onSetPinned ? [{ name: "togglePin", label: pinLabel }] : undefined
      }
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "togglePin") onSetPinned?.(!pinned);
      }}
      accessibilityState={{ selected: Boolean(selected) }}
      onPress={onPress}
      onLongPress={onSetPinned ? () => trigger.current?.open() : undefined}
      className={cn(
        "flex-row gap-3 px-4 py-3",
        selected ? "mx-2 rounded-xl bg-sidebar-accent px-2" : "active:bg-fill",
      )}
    >
      {bots.length > 1 ? (
        // A group: its first two Bots, overlapping, in the space one orb takes.
        <View className="size-10">
          <View className="absolute top-0 left-0">
            <BotOrb
              seed={lead?.seed ?? null}
              finish={lead?.finish}
              name={lead?.name ?? name}
              size={28}
            />
          </View>
          <View className="absolute right-0 bottom-0 rounded-full border-2 border-background">
            <BotOrb
              seed={bots[1]?.seed ?? null}
              finish={bots[1]?.finish}
              name={bots[1]?.name ?? name}
              size={26}
              state={working ? "working" : "idle"}
            />
          </View>
        </View>
      ) : (
        <View className="pt-0.5">
          <BotOrb
            seed={lead?.seed ?? null}
            finish={lead?.finish}
            name={lead?.name ?? name}
            size={40}
            state={working ? "working" : "idle"}
          />
        </View>
      )}
      <View className="flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text
            variant="caption"
            tone="muted"
            numberOfLines={1}
            className="flex-1"
          >
            {bots.map((bot) => bot.name).join(", ")}
          </Text>
          {pinned ? (
            <Icon icon={IconPin} size={14} color="accent-muted" />
          ) : null}
          {when ? (
            <Text variant="caption" tone="muted">
              {when}
            </Text>
          ) : null}
        </View>
        <View className="flex-row items-center gap-2">
          <Text
            variant="label"
            numberOfLines={1}
            className={cn("flex-1", unread && "font-semibold")}
          >
            {name}
          </Text>
          <MentionCount count={mentions} />
        </View>
        {lastMessage ? (
          <Text tone="muted" numberOfLines={2} className="text-sm leading-5">
            {lastMessage}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
  if (!onSetPinned) return row;
  return (
    <Popover>
      {/* A tap still opens the chat. This view gives the long-press menu its anchor. */}
      <Popover.Trigger asChild ref={trigger}>
        <View collapsable={false} role="none">
          {row}
        </View>
      </Popover.Trigger>
      <Popover.Portal unstable_accessibilityContainerViewIsModal>
        <Popover.Overlay accessible={false} className="bg-transparent" />
        <Popover.Content
          presentation="popover"
          placement="bottom"
          align="start"
          alignOffset={16}
          offset={4}
          width={224}
          className="rounded-xl border border-border bg-overlay p-1.5 shadow-lg"
          background={null}
        >
          <Text
            tone="muted"
            numberOfLines={1}
            className="px-2.5 pt-1 pb-0.5 text-sm"
          >
            {name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={pinLabel}
            onPress={() => {
              trigger.current?.close();
              onSetPinned(!pinned);
            }}
            className="min-h-11 flex-row items-center gap-2.5 rounded-lg px-2.5 active:bg-fill"
          >
            <Icon
              icon={pinned ? IconPinnedOff : IconPin}
              size={18}
              color="accent-muted"
            />
            <Text className="font-medium text-sm">{pinLabel}</Text>
          </Pressable>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
