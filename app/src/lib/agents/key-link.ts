import { keepCameFrom } from "@/lib/came-from";

/**
 * The way to a Bot's key: the screen under its Setup where the key is added, replaced or removed
 * (`/bots/$agentId/setup/key`). Only for whoever manages the Bot; anybody else is linked nothing.
 *
 * Linked from a conversation whose Bot's agent refused it (a RUN_ERROR coded `BOT_KEY_REFUSED`), from
 * the bar that names the Bots a move couldn't bring a key for, and from the Key row on Setup.
 */
export function botKeyLink(agentId: string) {
  return {
    to: "/bots/$agentId/setup/key",
    params: { agentId },
    // From the Key row on Setup, the Bot's page keeps its way back (lib/came-from.ts).
    state: keepCameFrom,
  } as const;
}

/** What a RUN_ERROR carries when the Bot's agent answered 401 or 403 (api/openapi.yaml, Bot.hasAuth). */
export const BOT_KEY_REFUSED = "BOT_KEY_REFUSED";
