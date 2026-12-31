import { Pressable, View } from "react-native";
import { Icon, PersonAvatar, Text } from "../components";
import { IconChevronRight, type TablerIcon } from "../icons";

/*
 * Account's list in the new design: the design's phone settings, drawn natively. Who is signed in heads it, as a row of
 * their own; the rows sit in named groups, 21 points in from the screen's edges. The design's values: rows 49 points
 * tall at 15 points, their glyphs 17 points with 11 between glyph and name; a group's name at 13 points, 7 above its
 * rows, 22 between groups; the person's initials in a 44-point circle, their name at 16 points.
 */

/** One row of Account's list in the new design: its glyph, its name, what it is set to, and the screen it opens. */
export function AccountRow({
  icon,
  title,
  value,
  onPress,
  tone = "default",
  chevron = true,
  disabled,
}: {
  icon: TablerIcon;
  title: string;
  value?: string;
  onPress: () => void;
  tone?: "default" | "danger";
  chevron?: boolean;
  disabled?: boolean;
}) {
  const danger = tone === "danger";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value ? `${title}, ${value}` : title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="active:bg-fill"
    >
      <View
        className={
          value
            ? "min-h-16 flex-row items-center gap-[11px] px-[21px] py-2"
            : "min-h-[49px] flex-row items-center gap-[11px] px-[21px] py-2"
        }
      >
        <Icon
          icon={icon}
          size={17}
          strokeWidth={1.75}
          color={danger ? "accent-danger" : "accent-foreground"}
        />
        <View className="flex-1">
          <Text
            tone={danger ? "danger" : "default"}
            numberOfLines={1}
            className="text-[15px] leading-[22px] tracking-[-0.2px]"
          >
            {title}
          </Text>
          {value ? (
            <Text
              tone="muted"
              numberOfLines={1}
              className="text-[13px] leading-[19px]"
            >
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

/** The name over a group of Account's rows in the new design. */
export function AccountHeading({ children }: { children: string }) {
  return (
    <Text
      tone="muted"
      accessibilityRole="header"
      numberOfLines={1}
      className="px-[21px] pt-[22px] pb-[7px] font-medium text-[13px] leading-[18px]"
    >
      {children}
    </Text>
  );
}

/** Who is signed in, at the head of Account in the new design: their initials, name and email, opening General. */
export function AccountPerson({
  name,
  email,
  onPress,
}: {
  name: string;
  email?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={email ? `${name}, ${email}` : name}
      onPress={onPress}
      className="active:bg-fill"
    >
      <View className="min-h-16 flex-row items-center gap-[11px] px-[21px] py-2">
        <PersonAvatar name={name} size={44} />
        <View className="flex-1">
          <Text
            numberOfLines={1}
            className="font-semibold text-[16px] leading-[23px] tracking-[-0.37px]"
          >
            {name}
          </Text>
          {email ? (
            <Text
              tone="muted"
              numberOfLines={1}
              className="text-[13px] leading-[19px]"
            >
              {email}
            </Text>
          ) : null}
        </View>
        <Icon icon={IconChevronRight} size={16} color="accent-muted" />
      </View>
    </Pressable>
  );
}
