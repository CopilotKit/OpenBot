import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { TablerIcon } from "../icons";
import { IconChevronRight } from "../icons";
import { cn } from "./cn";
import { Icon } from "./icon";
import { statusFill } from "./status-tint";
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
}: {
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
          <Text tone="muted" numberOfLines={3} className="text-sm leading-5">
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
 * A row of a list of settings, edge to edge as `ListRow` is but shorter, as the phone's own Settings and the web
 * app's settings list are drawn: the part's glyph, its name, what it is set to now when that says something (the
 * organization worked in) under it, and a chevron. A row that acts where it is (Sign out) has no chevron, and one that
 * can't be taken back is in the scheme's red.
 */
export function SettingRow({
  icon,
  title,
  value,
  onPress,
  tone = "default",
  chevron = true,
  disabled,
  accessibilityLabel,
}: {
  icon: TablerIcon;
  title: string;
  /** What the part is set to now, small and quiet under its name. */
  value?: string;
  onPress: () => void;
  tone?: "default" | "danger";
  chevron?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const danger = tone === "danger";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ?? (value ? `${title}, ${value}` : title)
      }
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="active:bg-fill"
    >
      <View className="min-h-[52px] flex-row items-center gap-4 px-4 py-2">
        <Icon
          icon={icon}
          size={22}
          strokeWidth={1.75}
          color={danger ? "accent-danger" : "accent-foreground"}
        />
        <View className="flex-1">
          <Text
            tone={danger ? "danger" : "default"}
            numberOfLines={1}
            className="text-base"
          >
            {title}
          </Text>
          {value ? (
            <Text tone="muted" numberOfLines={1} className="text-sm leading-5">
              {value}
            </Text>
          ) : null}
        </View>
        {chevron ? (
          <Icon icon={IconChevronRight} size={16} color="accent-muted" />
        ) : null}
      </View>
    </Pressable>
  );
}

/** The name over a group of rows on a top-level list, on the line the rows' glyphs start on. */
export function ListHeading({ children }: { children: string }) {
  return (
    <Text
      variant="caption"
      tone="muted"
      accessibilityRole="header"
      className="px-4 pt-7 pb-1 font-medium"
    >
      {children}
    </Text>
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
        tone === "danger" ? statusFill.danger : "bg-fill",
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
