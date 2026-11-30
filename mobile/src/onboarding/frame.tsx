/**
 * The frame every step of onboarding is drawn in, as the web app draws it at a phone's width
 * (app/src/components/onboarding/onboarding-frame.tsx): a header with Back from the second step on and a dash for
 * each step, the step's picture and words in the middle, and its buttons fixed at the foot, full width and round.
 * A new step slides in from the side it was reached from; with less motion it only fades.
 */
import { Button } from "heroui-native/button";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { FadeInLeft, FadeInRight } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { Icon, Notice, Text } from "../components";
import { cn } from "../components/cn";
import { IconCheck, IconChevronLeft } from "../icons";

const AwareScrollView = withUniwind(KeyboardAwareScrollView);

/** The header's height under the status bar, as the web app's. */
const HEADER = 68;

/** One dash a step, the one the person is on darker: how far through they are. */
function StepDashes({ at, of }: { at: number; of: number }) {
  if (of < 2) return null;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${at + 1} of ${of}`}
      className="w-full max-w-[228px] flex-row gap-1.5"
    >
      {Array.from({ length: of }, (_, index) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: one dash per step, in order
          key={index}
          className={cn(
            "h-1 flex-1 rounded-full",
            index === at ? "bg-foreground" : "bg-muted/35",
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

export function OnboardingFrame({
  stepKey,
  forward = true,
  at,
  of,
  onBack,
  title,
  body,
  picture,
  pictureFirst = false,
  children,
  notice,
  footnote,
  primary,
  secondary,
}: {
  /** Changes with the step, so the new one slides in. */
  stepKey: string;
  /** Whether it was reached going forward, which side it slides in from. */
  forward?: boolean;
  at: number;
  of: number;
  onBack?: () => void;
  title: string;
  body?: string[];
  picture?: ReactNode;
  /** The picture above the words, as the name step's orb. */
  pictureFirst?: boolean;
  children?: ReactNode;
  notice?: string;
  footnote?: string;
  primary: FrameButton;
  secondary?: FrameButton;
}) {
  const insets = useSafeAreaInsets();
  const enter = (forward ? FadeInRight : FadeInLeft).duration(300);
  return (
    <View className="flex-1 bg-background">
      <View style={{ paddingTop: insets.top }}>
        <View
          className="items-center justify-center px-4"
          style={{ height: HEADER }}
        >
          {onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              onPress={onBack}
              hitSlop={8}
              className="absolute left-4 size-11 items-center justify-center rounded-full border border-border bg-background active:opacity-70"
              style={{
                boxShadow: "0 4px 12px rgba(0, 0, 0, 0.12)",
              }}
            >
              <Icon icon={IconChevronLeft} size={22} />
            </Pressable>
          ) : null}
          <StepDashes at={at} of={of} />
        </View>
      </View>
      <AwareScrollView
        className="flex-1"
        contentContainerClassName="flex-grow px-4 pb-6"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        bottomOffset={24}
      >
        <Animated.View
          key={stepKey}
          entering={enter}
          className="w-full max-w-[448px] self-center pt-1.5"
        >
          {pictureFirst && picture ? (
            <View className="mb-6 items-center">{picture}</View>
          ) : null}
          <Text
            accessibilityRole="header"
            className="text-center font-semibold text-3xl leading-[38px] tracking-tight"
          >
            {title}
          </Text>
          {body?.length ? (
            <View className="mt-3 gap-2">
              {body.map((line) => (
                <Text key={line} tone="muted" className="text-center">
                  {line}
                </Text>
              ))}
            </View>
          ) : null}
          {children ? <View className="mt-6">{children}</View> : null}
          {!pictureFirst && picture ? (
            <View className="mt-8 items-center">{picture}</View>
          ) : null}
        </Animated.View>
      </AwareScrollView>
      <View
        className="bg-background px-4 pt-3"
        style={{ paddingBottom: Math.max(insets.bottom, 20) }}
      >
        <View className="w-full max-w-[448px] gap-3 self-center">
          <Notice message={notice} />
          {footnote ? (
            <Text tone="muted" className="text-center text-sm">
              {footnote}
            </Text>
          ) : null}
          <Button
            size="lg"
            className={cn(
              "h-[52px] rounded-full",
              primary.done && "bg-success",
            )}
            isDisabled={primary.disabled && !primary.done}
            onPress={primary.done ? undefined : primary.onPress}
          >
            {primary.done ? (
              <View className="flex-row items-center gap-2">
                <Icon icon={IconCheck} size={18} color="accent-background" />
                <Text className="font-semibold text-background text-sm">
                  {primary.label}
                </Text>
              </View>
            ) : (
              <Button.Label className="font-semibold text-sm">
                {primary.label}
              </Button.Label>
            )}
          </Button>
          {secondary ? (
            <Button
              size="lg"
              variant="outline"
              className="h-[52px] rounded-full"
              isDisabled={secondary.disabled}
              onPress={secondary.onPress}
            >
              <Button.Label className="font-semibold text-sm">
                {secondary.label}
              </Button.Label>
            </Button>
          ) : null}
        </View>
      </View>
    </View>
  );
}
