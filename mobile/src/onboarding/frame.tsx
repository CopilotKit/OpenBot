/**
 * The page every onboarding step is drawn on, the same for each so a new step is only its words and its content:
 * a dash for each step at the top with Back beside it from the second step on, then an optional picture, the
 * step's title and one line under it, what the step asks for, and its buttons fixed at the foot. A new step slides
 * in from the side it was reached from; with less motion it only fades.
 *
 * Drawn as each platform draws a first-run screen: the platform's own back glyph (iOS's chevron, Android's
 * arrow), the title centered, and one wide button the thumb reaches, with a quieter one under it when there is a
 * way out.
 */
import { Button } from "heroui-native/button";
import type { ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import {
  KeyboardAwareScrollView,
  KeyboardStickyView,
} from "react-native-keyboard-controller";
import Animated, { FadeInLeft, FadeInRight } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { Icon, Notice, Text } from "../components";
import { cn } from "../components/cn";
import { IconArrowLeft, IconCheck, IconChevronLeft } from "../icons";

const AwareScrollView = withUniwind(KeyboardAwareScrollView);
const StickyView = withUniwind(KeyboardStickyView);

/** One dash a step, the one the person is on darker: how far through they are. None for a single step. */
function StepDashes({ at, of }: { at: number; of: number }) {
  if (of < 2) return null;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${at + 1} of ${of}`}
      className="w-full max-w-[200px] flex-row gap-1.5"
    >
      {Array.from({ length: of }, (_, index) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: one dash per step, in order
          key={index}
          className={cn(
            "h-1 flex-1 rounded-full",
            index <= at ? "bg-foreground" : "bg-foreground/15",
          )}
        />
      ))}
    </View>
  );
}

export type FrameButton = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** The step is done: the button says so, with a tick, in the color of what worked. */
  done?: boolean;
};

export type FrameProps = {
  /** Changes with the step, so the new one slides in. */
  stepKey: string;
  /** Whether it was reached going forward: which side it slides in from. */
  forward?: boolean;
  at: number;
  of: number;
  onBack?: () => void;
  /** A picture over the title. */
  hero?: ReactNode;
  title: string;
  /** One line under the title: what the step is for. */
  body?: string;
  children?: ReactNode;
  /** What went wrong, over the buttons. */
  notice?: string;
  /** Fine print over the buttons, about what pressing them means: the terms. */
  footnote?: ReactNode;
  primary: FrameButton;
  /** The quieter way out, under the main button. */
  secondary?: FrameButton;
};

export function OnboardingFrame({
  stepKey,
  forward = true,
  at,
  of,
  onBack,
  hero,
  title,
  body,
  children,
  notice,
  footnote,
  primary,
  secondary,
}: FrameProps) {
  const insets = useSafeAreaInsets();
  const enter = (forward ? FadeInRight : FadeInLeft).duration(280);
  return (
    <View className="flex-1 bg-background">
      <View
        className="h-14 flex-row items-center justify-center px-4"
        style={{ marginTop: insets.top }}
      >
        {onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={onBack}
            hitSlop={12}
            className="absolute left-2 size-11 items-center justify-center rounded-full active:bg-fill"
          >
            <Icon
              icon={Platform.OS === "ios" ? IconChevronLeft : IconArrowLeft}
              size={24}
            />
          </Pressable>
        ) : null}
        <StepDashes at={at} of={of} />
      </View>
      <AwareScrollView
        className="flex-1"
        contentContainerClassName="flex-grow px-5 pt-6 pb-8"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        bottomOffset={24}
      >
        <Animated.View
          key={stepKey}
          entering={enter}
          className="w-full max-w-[440px] self-center"
        >
          {hero ? <View className="mb-6 items-center">{hero}</View> : null}
          <Text
            accessibilityRole="header"
            className="text-center font-semibold text-[28px] leading-[34px] tracking-tight"
          >
            {title}
          </Text>
          {body ? (
            <Text tone="muted" className="mt-2 text-center">
              {body}
            </Text>
          ) : null}
          {children ? <View className="mt-8">{children}</View> : null}
        </Animated.View>
      </AwareScrollView>
      {/* The buttons ride on the keyboard while a field is being typed in, so the step can always go on. */}
      <StickyView
        offset={{ opened: Math.max(insets.bottom, 16) - 12 }}
        className="bg-background px-5 pt-2"
        style={{ paddingBottom: Math.max(insets.bottom, 16) }}
      >
        <View className="w-full max-w-[440px] gap-2 self-center">
          <Notice message={notice} />
          {footnote ? <View className="px-2 pb-2">{footnote}</View> : null}
          <Button
            size="lg"
            className={cn("rounded-full", primary.done && "bg-success")}
            isDisabled={primary.disabled && !primary.done}
            onPress={primary.done ? undefined : primary.onPress}
          >
            {primary.done ? (
              <Icon icon={IconCheck} size={18} color="accent-background" />
            ) : null}
            <Button.Label className={primary.done ? "text-background" : ""}>
              {primary.label}
            </Button.Label>
          </Button>
          {secondary ? (
            <Button
              size="lg"
              variant="ghost"
              className="rounded-full"
              isDisabled={secondary.disabled}
              onPress={secondary.onPress}
            >
              <Button.Label>{secondary.label}</Button.Label>
            </Button>
          ) : null}
        </View>
      </StickyView>
    </View>
  );
}
