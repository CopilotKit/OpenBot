import { Pressable, View } from "react-native";
import { IconChevronRight } from "../icons";
import { BotOrb } from "./bot-orb";
import { Icon } from "./icon";
import { Text } from "./text";

/**
 * A Bot in the list of Bots: its orb, its name, and what it does under it in full, as a phone's own
 * lists are a row to a thing. Two to a row cut what a Bot does to a few words. With no `onPress` it
 * is a Bot the person can see but not open (in a group, one only another member may use): the same
 * row, with no chevron and nothing to press.
 */
export function BotTile({
  name,
  seed,
  finish,
  title,
  working,
  onPress,
}: {
  name: string;
  seed: string | null;
  /** The finish somebody chose for the Bot, drawn with its seed. */
  finish: string | null | undefined;
  title?: string;
  working?: boolean;
  onPress?: () => void;
}) {
  const body = (
    <>
      <BotOrb
        seed={seed}
        finish={finish}
        name={name}
        size={44}
        state={working ? "working" : "idle"}
      />
      <View className="flex-1 gap-0.5">
        <Text variant="label" numberOfLines={1}>
          {name}
        </Text>
        {title ? (
          <Text tone="muted" numberOfLines={2} className="text-sm leading-5">
            {title}
          </Text>
        ) : null}
      </View>
    </>
  );
  if (!onPress)
    return (
      <View
        accessible
        accessibilityLabel={name}
        className="flex-row items-center gap-3 px-4 py-3"
      >
        {body}
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}`}
      onPress={onPress}
      className="flex-row items-center gap-3 px-4 py-3 active:bg-fill"
    >
      {body}
      <Icon icon={IconChevronRight} size={16} color="accent-muted" />
    </Pressable>
  );
}
