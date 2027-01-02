import type { Bot, ConversationMember } from "./api/generated/model";

/** A Bot in a group, as its details draw it. */
export type GroupBotRow = {
  id: string;
  name: string;
  seed: string | null;
  finish: string | null | undefined;
  title?: string;
  /** Whether the person may open it: false for a Bot only another member may use. */
  opens: boolean;
};

/**
 * EVERY BOT IN A GROUP, AS ITS DETAILS LIST THEM, for everyone in it: each drawn from the person's own
 * record of it, else from what the members list says of it (a Bot somebody else brought in), never
 * "Bot" for one they can read but not use. Only a Bot the person may use opens its page (the members
 * list's `canUse`): a private Bot another member brought in stays its owner's alone, as the web app's
 * People panel offers nothing on its row. A server before `canUse` says nothing, and every Bot opens
 * as it always has.
 */
export function groupBotsOf(
  botIds: readonly string[],
  members: readonly ConversationMember[] | undefined,
  own: readonly Bot[] | undefined,
): GroupBotRow[] {
  return botIds.map((id) => {
    const bot = own?.find((item) => item.id === id);
    const member = members?.find(
      (item) => item.kind === "bot" && item.id === id,
    );
    return {
      id,
      name: bot?.name || member?.name || "Bot",
      seed: bot?.avatarSeed ?? member?.avatarSeed ?? null,
      finish: bot ? bot.finish : member?.finish,
      ...(bot?.title ? { title: bot.title } : {}),
      opens: member?.canUse !== false,
    };
  });
}
