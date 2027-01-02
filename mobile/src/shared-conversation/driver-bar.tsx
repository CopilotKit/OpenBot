import { Pressable, useColorScheme, View } from "react-native";
import { type FinishedBot, finishOf, finishPaint } from "../bot-finish";
import { Text } from "../components";
import { SEND_SPOT, useSwapPress } from "../swap-press";
import { type DriverState, driverAction, driverLine } from "./driver";
import { BotFace, PersonFace } from "./faces";

/**
 * In place of the message box while a Bot drives a shared subthread: who drives, and Take over (./driver.ts).
 *
 * The design's `#driverBar` on a phone: 44px tall, 8px in from the start, 6px between; the Bot's 24px orb and
 * "{Bot} is driving" in 14px muted words with the name in ink at 535; Take over a 44px pill, 14px across, 13px at 560,
 * on the Bot's own choice face (its finish). Once somebody else won, "Someone else is driving" and Refresh, quiet.
 */
export function DriverBar({
  state,
  bot,
  person,
  onTakeOver,
  onRefresh,
}: {
  state: DriverState;
  bot: FinishedBot & { name: string };
  /** Who of the people drives, in the `person` state (S6 `driverPersonId`). */
  person?: string;
  onTakeOver: () => void;
  onRefresh: () => void;
}) {
  const scheme = useColorScheme();
  const byPerson = state === "person";
  const line = driverLine(state, byPerson ? (person ?? "Someone") : bot.name);
  const action = driverAction(state);
  const strong = action?.label === "Take over";
  // The bar takes the box's place once the Bot starts on what was sent: its button appears under that tap, and settles.
  const gate = useSwapPress(action ? action.label : undefined, {
    pending: action?.busy,
    place: SEND_SPOT,
  });
  if (!line || !action) return null;
  const paint = finishPaint(finishOf(bot)?.finish, scheme).composer;
  return (
    <View
      className="flex-row items-center justify-between"
      style={{ minHeight: 44, paddingLeft: 8, gap: 6 }}
    >
      <View
        accessible
        className="min-w-0 flex-1 flex-row items-center"
        style={{ gap: 8, minHeight: 44 }}
      >
        {line.lead ? (
          byPerson ? (
            <PersonFace name={line.lead} size={24} />
          ) : (
            <BotFace bot={bot} size={24} />
          )
        ) : null}
        <Text
          numberOfLines={2}
          tone="muted"
          style={{ fontSize: 14, lineHeight: 19, letterSpacing: -0.18 }}
        >
          {line.lead ? (
            <Text
              weight={535}
              className="text-foreground"
              style={{ fontSize: 14 }}
            >
              {line.lead}
            </Text>
          ) : null}
          {line.rest}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: gate.inert, busy: gate.busy }}
        disabled={action.busy}
        onPress={() => gate.press(strong ? onTakeOver : onRefresh)}
        className={strong ? "active:opacity-80" : "active:bg-fill"}
        style={{
          minHeight: 44,
          minWidth: 44,
          paddingHorizontal: 14,
          borderRadius: 999,
          justifyContent: "center",
          opacity: action.busy ? 0.6 : 1,
          ...(strong ? { backgroundColor: paint.choiceFill } : {}),
        }}
      >
        <Text
          // The design's Take over: 560 (its `.takeOver`).
          weight={560}
          className={strong ? undefined : "text-muted"}
          style={{
            fontSize: 13,
            lineHeight: 16,
            letterSpacing: -0.16,
            ...(strong ? { color: paint.choiceInk } : {}),
          }}
        >
          {action.label}
        </Text>
      </Pressable>
    </View>
  );
}
