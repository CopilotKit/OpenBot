import type { ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";
import { Icon, Text } from "../components";
import { IconChevronRight, IconExternalLink, type TablerIcon } from "../icons";
import type { PhoneImportSource } from "./sources";

/*
 * The Import screens' parts in the new design, drawn as the design's phone settings draw theirs (Account's list,
 * src/account/account-list.tsx): 21 points in from the screen's edges, rows 49 points tall at 15 points with 17-point
 * glyphs 11 points from the name, a line under the name at 13 points, the design's hint at 15 points in the quiet
 * tone. Rows here can take two lines for a file's name or what an import brought.
 */

/** One row of an Import screen: its glyph, its name, a line under it, and what trails it or a chevron. */
export function ImportRow({
  icon,
  title,
  value,
  onPress,
  trailing,
  chevron = Boolean(onPress) && !trailing,
  disabled,
  accessibilityLabel,
  titleLines = 2,
}: {
  icon: TablerIcon;
  title: string;
  /** How many lines the name may take: a note from the server takes what it needs. */
  titleLines?: number;
  value?: string;
  onPress?: () => void;
  trailing?: ReactNode;
  chevron?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const content = (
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
        color="accent-foreground"
      />
      <View className="flex-1">
        <Text
          numberOfLines={titleLines}
          className="text-[15px] leading-[22px] tracking-[-0.2px]"
        >
          {title}
        </Text>
        {value ? (
          <Text
            tone="muted"
            numberOfLines={2}
            className="text-[13px] leading-[19px]"
          >
            {value}
          </Text>
        ) : null}
      </View>
      {trailing}
      {chevron ? (
        <Icon icon={IconChevronRight} size={16} color="accent-muted" />
      ) : null}
    </View>
  );
  if (!onPress) return content;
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
      {content}
    </Pressable>
  );
}

/** The design's quiet paragraph on an Import screen. */
export function ImportHint({ text }: { text: string }) {
  return (
    <Text
      tone="muted"
      className="px-[21px] pt-[18px] text-[15px] leading-[21px] tracking-[-0.1px]"
    >
      {text}
    </Text>
  );
}

/** How to get the chosen assistant's export: its numbered steps, a step's link out, and its note. */
export function SourceSteps({ source }: { source: PhoneImportSource }) {
  return (
    <View className="gap-2.5 px-[21px] pt-4">
      {source.steps.map((step, index) => (
        <View key={step.text} className="flex-row items-start gap-2.5">
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="size-5 items-center justify-center rounded-full bg-fill"
          >
            <Text
              tone="muted"
              className="font-medium text-[12px] leading-[16px] tabular-nums"
            >
              {index + 1}
            </Text>
          </View>
          <View className="flex-1 gap-1">
            <Text className="text-[14px] leading-[20px]">{step.text}</Text>
            {step.link ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={step.link.label}
                onPress={() => {
                  if (step.link)
                    void Linking.openURL(step.link.url).catch(() => {});
                }}
                className="flex-row items-center gap-1 self-start"
              >
                <Text className="text-[14px] leading-[20px] underline">
                  {step.link.label}
                </Text>
                <Icon
                  icon={IconExternalLink}
                  size={14}
                  color="accent-foreground"
                />
              </Pressable>
            ) : null}
          </View>
        </View>
      ))}
      {source.note ? (
        <Text tone="muted" className="text-[13px] leading-[19px]">
          {source.note}
        </Text>
      ) : null}
    </View>
  );
}

/** How far something has got, 0 to 100, as a thin bar the width of the column; null draws an empty track. */
export function ProgressBar({
  percent,
  label,
}: {
  percent: number | null;
  label: string;
}) {
  const now =
    percent === null ? undefined : Math.max(0, Math.min(100, percent));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={
        now === undefined ? undefined : { min: 0, max: 100, now }
      }
      className="h-1.5 overflow-hidden rounded-full bg-fill"
    >
      {now === undefined ? null : (
        <View
          className="h-full rounded-full bg-foreground"
          style={{ width: `${now}%` }}
        />
      )}
    </View>
  );
}
