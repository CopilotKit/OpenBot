import { View } from "react-native";
import type { FinishedBot } from "../bot-finish";
import { Text } from "../components";
import { BotOrb } from "../components/bot-orb";

/**
 * Faces in a shared conversation, in the new design: a person is a circle with their initials, a Bot its orb in its
 * finish (../bot-finish.ts), so a person never reads as a Bot.
 *
 * The person's circle is the design's `.personFace`: the hover fill, muted initials at 550, 10px at its 25px (the
 * letters grow with the circle). A Bot is the app's own orb, in its finish.
 */
export function PersonFace({
  name,
  size = 25,
}: {
  name: string;
  size?: number;
}) {
  const initials = name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase())
    .join("")
    .slice(0, 2);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      className="items-center justify-center rounded-full bg-fill"
      style={{ width: size, height: size }}
    >
      <Text
        className="text-muted"
        style={{
          fontSize: size * 0.4,
          lineHeight: size * 0.52,
          fontWeight: "600",
          letterSpacing: 0,
        }}
      >
        {initials || "?"}
      </Text>
    </View>
  );
}

/** A Bot's orb in its finish: the app's own orb (../components/bot-orb.tsx), at a face's size. */
export function BotFace({
  bot,
  size = 24,
}: {
  bot: FinishedBot & { name: string };
  size?: number;
}) {
  return (
    <BotOrb
      seed={bot.avatarSeed || bot.id}
      finish={bot.finish}
      name={bot.name}
      size={size}
    />
  );
}

/**
 * Who is in it, overlapping: up to three Bots, then up to three people, each 6px over the last with a 2px ring of the
 * page around it (the design's `.orbSlot + .orbSlot`).
 */
export function FacePile({
  bots,
  people,
  size = 24,
}: {
  bots: readonly (FinishedBot & { name: string })[];
  people: readonly { id: string; name: string }[];
  size?: number;
}) {
  const faces = [
    ...bots.slice(0, 3).map((bot) => ({
      key: `bot:${bot.id}`,
      face: <BotFace bot={bot} size={size} />,
    })),
    ...people.slice(0, 3).map((person) => ({
      key: `person:${person.id}`,
      face: <PersonFace name={person.name} size={size} />,
    })),
  ];
  return (
    <View className="flex-row" accessibilityElementsHidden>
      {faces.map(({ key, face }, index) => (
        <View
          key={key}
          className="rounded-full border-2 border-background"
          style={{
            marginLeft: index > 0 ? -6 : 0,
            zIndex: faces.length - index,
          }}
        >
          {face}
        </View>
      ))}
    </View>
  );
}
