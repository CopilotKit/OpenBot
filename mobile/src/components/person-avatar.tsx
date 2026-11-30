import { View } from "react-native";
import { Text } from "./text";

/** A person, as their initials in a quiet circle. */
export function PersonAvatar({
  name,
  size = 36,
}: {
  name: string;
  size?: number;
}) {
  const initials = name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      className="items-center justify-center rounded-full border border-border bg-fill"
      style={{ width: size, height: size }}
    >
      {/* The letters grow with the circle: at a list's size they are a caption, on a profile a heading. */}
      <Text
        className="font-semibold"
        style={{ fontSize: size * 0.34, lineHeight: size * 0.46 }}
      >
        {initials || "?"}
      </Text>
    </View>
  );
}
