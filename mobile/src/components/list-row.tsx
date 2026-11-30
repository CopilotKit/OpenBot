import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { TablerIcon } from "../icons";
import { IconChevronRight } from "../icons";
import { cn } from "./cn";
import { Icon } from "./icon";
import { Text } from "./text";

/** How wide what leads a row is, so every row's words start on the same line down the screen. */
const LEAD = 40;

/**
 * A row of a phone's own list, edge to edge with no card around it, as Chats and Bots are drawn: what leads it,
 * its name, a line under it, and what trails it. For a top-level screen's list. A page of settings, with its
 * card and hairlines, is `Rows`.
 *
 * It presses to the screen's edges. A row that opens something shows a chevron. One that acts where it is (a
 * pick, a switch) brings its own `trailing` or none.
 */
export function ListRow({
  leading,
  title,
  description,
  trailing,
  onPress,
  chevron = false,
  disabled,
  accessibilityLabel,
  accessibilityState,
  descriptionLines = 3,
}: {
  /** How many lines the description may take before it is cut. */
  descriptionLines?: number;
  leading?: ReactNode;
  title: string;
  description?: string;
  trailing?: ReactNode;
  onPress?: () => void;
  /** True for a row that opens a page. */
  chevron?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityState?: { selected?: boolean; busy?: boolean };
}) {
  const content = (
    <View className="min-h-16 flex-row items-center gap-3 px-4 py-2.5">
      {leading}
      <View className="flex-1 gap-0.5">
        <Text variant="label" numberOfLines={2}>
          {title}
        </Text>
        {description ? (
          <Text
            tone="muted"
            numberOfLines={descriptionLines}
            className="text-sm leading-5"
          >
            {description}
          </Text>
        ) : null}
      </View>
      {trailing ??
        (chevron ? (
          <Icon icon={IconChevronRight} size={16} color="accent-muted" />
        ) : null)}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ ...accessibilityState, disabled }}
      disabled={disabled}
      onPress={onPress}
      className="active:bg-fill"
    >
      {content}
    </Pressable>
  );
}

/**
 * What leads a row for an organization: its first letter on a quiet rounded square. A person is a circle
 * (`PersonAvatar`) and a Bot is its orb, so the shape alone says which of the three a row is.
 */
export function Monogram({
  name,
  size = LEAD,
}: {
  name: string;
  size?: number;
}) {
  const letter = name.trim()[0]?.toUpperCase() ?? "?";
  return (
    <View
      // Said by the row's own name beside it.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="items-center justify-center bg-fill"
      style={{ width: size, height: size, borderRadius: size * 0.28 }}
    >
      <Text
        className="font-semibold"
        style={{ fontSize: size * 0.42, lineHeight: size * 0.56 }}
      >
        {letter}
      </Text>
    </View>
  );
}

/** What leads a row that is about a thing, not somebody: its icon on the same quiet ground, round. */
export function RowGlyph({
  icon,
  tone = "default",
  size = LEAD,
}: {
  icon: TablerIcon;
  tone?: "default" | "danger";
  size?: number;
}) {
  return (
    <View
      className={cn(
        "items-center justify-center rounded-full",
        tone === "danger" ? "bg-danger/10" : "bg-fill",
      )}
      style={{ width: size, height: size }}
    >
      <Icon
        icon={icon}
        size={size * 0.5}
        color={tone === "danger" ? "accent-danger" : "accent-foreground"}
      />
    </View>
  );
}
