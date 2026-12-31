/**
 * The chat Bot's finish, painted for the phone's scheme: the one colour the main chat's parts set by style (the sent
 * bubble, Send, Take over), since a class can't name a colour that depends on the Bot (../bot-finish.ts).
 */
import { useColorScheme } from "react-native";
import { type FinishedBot, finishOf, finishPaint } from "../bot-finish";
import type { FinishPaint } from "../finishes";

export type ChatPaint = Pick<FinishPaint, "message" | "composer">;

/** The Bot's paint in the scheme the phone shows now; undefined while the Bot isn't read. */
export function useChatPaint(
  bot: FinishedBot | undefined,
): ChatPaint | undefined {
  const scheme = useColorScheme();
  if (!bot) return undefined;
  return finishPaint(finishOf(bot)?.finish, scheme);
}
