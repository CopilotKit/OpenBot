/**
 * The page every onboarding step is drawn on, the same for each so a new step is only its words and its content:
 * Back and a dash for each step at the top, the way out (Sign out) at the top's other end, the step centered in
 * the space between, and one wide button at the foot that rides on the keyboard. A step taller than the screen
 * starts at the top and scrolls. A new step slides in from the side it was reached from; with less motion it only
 * fades.
 *
 * Drawn as each platform draws a first-run screen: the platform's own back glyph (iOS's chevron, Android's arrow),
 * Android's back gesture going back a step, Sign out as a text button in iOS's bar and in an overflow menu on
 * Android, and a disabled button in the platform's quiet fill.
 */
import MenuView from "@expo/ui/community/menu";
import { Button } from "heroui-native/button";
import { type ReactNode, useEffect } from "react";
import { BackHandler, Platform, Pressable, View } from "react-native";
import {
  KeyboardAwareScrollView,
  KeyboardStickyView,
} from "react-native-keyboard-controller";
import Animated, { FadeInLeft, FadeInRight } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { Icon, Notice, Text } from "../components";
import { cn } from "../components/cn";
import {
  IconArrowLeft,
  IconCheck,
  IconChevronLeft,
  IconDotsVertical,
} from "../icons";

const AwareScrollView = withUniwind(KeyboardAwareScrollView);
const StickyView = withUniwind(KeyboardStickyView);

/** One dash a step, those done and the current one dark: how far through they are. None for a single step. */
function StepDashes({ at, of }: { at: number; of: number }) {
  if (of < 2) return null;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${at + 1} of ${of}`}
      className="w-full max-w-[160px] flex-row gap-1.5"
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

/** The way out at the top's end: iOS's text button in the bar, Android's overflow menu. */
function Exit({ exit }: { exit: FrameButton }) {
  if (Platform.OS === "ios")
    return (
      <Pressable
        accessibilityRole="button"
        onPress={exit.disabled ? undefined : exit.onPress}
        hitSlop={12}
        className="absolute right-2 h-11 justify-center px-3 active:opacity-60"
      >
        <Text className="text-[17px]">{exit.label}</Text>
      </Pressable>
    );
  return (
    <View className="absolute right-2">
      <MenuView
        actions={[{ id: "exit", title: exit.label }]}
        onPressAction={() => {
          if (!exit.disabled) exit.onPress();
        }}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel="More options"
          className="size-11 items-center justify-center rounded-full"
        >
          <Icon icon={IconDotsVertical} size={22} />
        </View>
      </MenuView>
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
  /** The way out of onboarding that isn't a skip: Sign out. */
  exit?: FrameButton;
  /** A picture over the title. */
  hero?: ReactNode;
  title: string;
  /** One line under the title: what the step is for. */
  body?: string;
  children?: ReactNode;
  /** What went wrong, over the button. */
  notice?: string;
  /** Fine print over the button, about what pressing it means: the terms. */
  footnote?: ReactNode;
  primary: FrameButton;
};

export function OnboardingFrame({
  stepKey,
  forward = true,
  at,
  of,
  onBack,
  exit,
  hero,
  title,
  body,
  children,
  notice,
  footnote,
  primary,
}: FrameProps) {
  const insets = useSafeAreaInsets();
  const enter = (forward ? FadeInRight : FadeInLeft).duration(280);
  // Android's back gesture goes back a step, as Back does, and leaves the app only from the first.
  useEffect(() => {
    if (!onBack) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        onBack();
        return true;
      },
    );
    return () => subscription.remove();
  }, [onBack]);
  const disabled = Boolean(primary.disabled) && !primary.done;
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
        {exit ? <Exit exit={exit} /> : null}
      </View>
      <AwareScrollView
        className="flex-1"
        contentContainerClassName="flex-grow justify-center px-5 py-6"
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
            className={cn(
              "rounded-full",
              primary.done && "bg-success",
              // The platforms' own disabled look: a quiet fill and a quiet label, not the button faded.
              disabled && "bg-foreground/10 disabled:opacity-100",
            )}
            isDisabled={disabled}
            onPress={primary.done ? undefined : primary.onPress}
          >
            {primary.done ? (
              <Icon icon={IconCheck} size={18} color="accent-background" />
            ) : null}
            <Button.Label
              className={cn(
                primary.done && "text-background",
                disabled && "text-foreground/40",
              )}
            >
              {primary.label}
            </Button.Label>
          </Button>
        </View>
      </StickyView>
    </View>
  );
}
