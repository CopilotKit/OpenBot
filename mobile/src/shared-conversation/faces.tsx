import { useId } from "react";
import { useColorScheme, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { type FinishedBot, finishOf, finishPaint } from "../bot-finish";
import { Text } from "../components";

/**
 * Faces in a shared conversation, in the new design: a person is a circle with their initials, a Bot its orb in its
 * finish (../bot-finish.ts), so a person never reads as a Bot.
 *
 * The person's circle is the design's `.personFace`: the hover fill, muted initials at 550, 10px at its 25px (the
 * letters grow with the circle). A Bot's orb is its finish's sphere: lit from its hot point, deepening from `from` to
 * `to`, with its glow and its rim.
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

/** A Bot's orb in its finish. */
export function BotFace({
  bot,
  size = 24,
}: {
  bot: FinishedBot & { name: string };
  size?: number;
}) {
  const scheme = useColorScheme();
  const { finish, tilt } = finishOf(bot);
  const sphere = finishPaint(finish, scheme).sphere;
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  // The hot point sits up and to the right, turned by the Bot's own tilt.
  const turn = (tilt * Math.PI) / 180;
  const hotX = 50 + 22 * Math.cos(-Math.PI / 4 + turn);
  const hotY = 50 + 22 * Math.sin(-Math.PI / 4 + turn);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={bot.name}
      style={{ width: size, height: size }}
    >
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <RadialGradient
            id={`${id}body`}
            cx={`${hotX}%`}
            cy={`${hotY}%`}
            r="80%"
          >
            <Stop offset="0" stopColor={sphere.hot} />
            <Stop offset="0.32" stopColor={sphere.from} />
            <Stop offset="1" stopColor={sphere.to} />
          </RadialGradient>
          <RadialGradient id={`${id}glow`} cx="38%" cy="74%" r="46%">
            <Stop offset="0" stopColor={sphere.glow} stopOpacity="0.55" />
            <Stop offset="1" stopColor={sphere.glow} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id={`${id}rim`} cx="50%" cy="50%" r="50%">
            <Stop offset="0.86" stopColor={sphere.rim} stopOpacity="0" />
            <Stop
              offset="1"
              stopColor={sphere.rim}
              stopOpacity={String(sphere.light)}
            />
          </RadialGradient>
        </Defs>
        <Circle cx="50" cy="50" r="50" fill={`url(#${id}body)`} />
        <Circle cx="50" cy="50" r="50" fill={`url(#${id}glow)`} />
        <Circle cx="50" cy="50" r="50" fill={`url(#${id}rim)`} />
      </Svg>
    </View>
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
