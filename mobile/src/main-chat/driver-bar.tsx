import { Pressable, View } from "react-native";
import { BotOrb } from "../components/bot-orb";
import { cn } from "../components/cn";
import { Text } from "../components/text";
import { CHECKS_SAID } from "../coordinator";
import { SEND_SPOT, useSwapPress } from "../swap-press";
import { reviewLabel, type Waiting } from "./driver";
import type { ChatPaint } from "./paint";

/**
 * In place of the message box, in a subthread its Bot drives: who is driving, and Take over.
 *
 * The design's `#driverBar` at a phone's size: the Bot's 24px orb and "{Bot} is driving" in 14px muted words with the
 * name in ink, 8px in from the box's edge with 6px between, and Take over as a pill 44px high and 14px across on the
 * Bot's choice face. While the Bot waits on the person (an approval, a pause, a request) a Review button shows that
 * card, and Take over goes quiet beside it: taking over answers nothing.
 */
export function DriverBar({
  bot,
  waiting,
  computerStep = false,
  pending = false,
  paint,
  onTakeOver,
  onReview,
}: {
  /**
   * The Bot as the one rule names it (../use-listed-bots.ts `shown`). `checks`: the coordinator's Bot in the new design,
   * whose work is the Inbox's: the bar says "Run by your checks across Bots", with no orb, never "{Bot} is driving".
   */
  bot: {
    name: string;
    seed: string | null;
    finish: string | null | undefined;
    checks?: boolean;
  };
  waiting: Waiting;
  /** The Bot is working on its computer: the bar names the subthread, which is all Take over takes. */
  computerStep?: boolean;
  pending?: boolean;
  /** The Bot's finish: Take over's face and ink. */
  paint?: ChatPaint;
  onTakeOver: () => void;
  /** Shows the waiting card. Absent, no Review button. */
  onReview?: () => void;
}) {
  // The bar takes the box's place once the Bot starts on what was sent: Take over appears under that tap, and settles.
  const takeOver = useSwapPress("take-over", { pending, place: SEND_SPOT });
  const review = onReview ? reviewLabel(waiting) : null;
  const asksUser = waiting.kind !== "none";
  const whole = computerStep && !asksUser;
  const label = bot.checks
    ? CHECKS_SAID.driving
    : `${bot.name}${whole ? " is driving this subthread" : " is driving"}`;
  return (
    <View
      className="min-h-11 flex-row items-center justify-between gap-1.5 pl-2"
      accessibilityLabel={label}
    >
      <View className="min-h-11 min-w-0 shrink flex-row items-center gap-2.5">
        {bot.checks ? null : (
          <BotOrb
            seed={bot.seed}
            finish={bot.finish}
            name={bot.name}
            size={24}
          />
        )}
        <Text
          numberOfLines={2}
          className="shrink text-[14px] leading-[19px] tracking-[-0.18px] text-muted"
        >
          {bot.checks ? (
            CHECKS_SAID.driving
          ) : (
            <>
              <Text weight={535} className="text-[14px] text-foreground">
                {bot.name}
              </Text>
              {whole ? " is driving this subthread" : " is driving"}
            </>
          )}
        </Text>
      </View>
      <View className="shrink-0 flex-row items-center gap-1">
        {review ? (
          <Pressable
            accessibilityRole="button"
            onPress={onReview}
            className="min-h-11 min-w-11 items-center justify-center rounded-md px-1"
          >
            <Text
              weight={560}
              className="text-[13px]"
              style={paint ? { color: paint.composer.choiceInk } : undefined}
            >
              {review}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityHint={label}
          accessibilityState={{ disabled: takeOver.inert, busy: takeOver.busy }}
          disabled={pending}
          onPress={() => takeOver.press(onTakeOver)}
          className={cn(
            "min-h-11 min-w-11 items-center justify-center rounded-full px-3.5 active:opacity-70",
            pending && "opacity-60",
            asksUser || !paint ? "bg-transparent" : undefined,
          )}
          style={
            !asksUser && paint
              ? { backgroundColor: paint.composer.choiceFill }
              : undefined
          }
        >
          <Text
            numberOfLines={1}
            // The design's Take over: 560 (its `.takeOver`).
            weight={560}
            className={cn(
              "text-[13px] leading-4 tracking-[-0.16px]",
              asksUser && "text-muted",
            )}
            style={
              !asksUser && paint
                ? { color: paint.composer.choiceInk }
                : undefined
            }
          >
            {whole ? "Take over subthread" : "Take over"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
