import { useQuery } from "@tanstack/react-query";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import type { Import, MoveNoteBot } from "@/lib/api/generated/model";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { importListQueryOptions } from "./queries";

/** The note a move leaves for a Bot whose key couldn't come across (api/openapi/moves.yaml). */
export const BOT_KEY_NOT_BROUGHT = "bot-key-not-brought";

/**
 * Every Bot the person's finished moves said needs its key set again, once each, newest move first.
 * Only `imported` moves count, as for the apps to reconnect (`movedApps`).
 */
export function movedBotsWithoutKey(imports: readonly Import[]): MoveNoteBot[] {
  const seen = new Set<string>();
  const bots: MoveNoteBot[] = [];
  for (const move of imports) {
    if (move.status !== "imported") continue;
    for (const note of move.notes ?? []) {
      if (note.code !== BOT_KEY_NOT_BROUGHT) continue;
      for (const bot of note.bots ?? []) {
        if (seen.has(bot.id)) continue;
        seen.add(bot.id);
        bots.push(bot);
      }
    }
  }
  return bots;
}

/**
 * The listed Bots still without a key, as they are here now: a Bot given its key since (`hasAuth`)
 * is done, and one that no longer exists, or isn't the person's to change, has nothing to do.
 * Named as it is called now, which may have changed since the move.
 */
export function stillWithoutKey(
  listed: readonly MoveNoteBot[],
  bots: readonly AgentProfile[],
): MoveNoteBot[] {
  const here = new Map(bots.map((bot) => [bot.id, bot]));
  return listed.flatMap((entry) => {
    const bot = here.get(entry.id);
    return bot?.canManage && !bot.hasAuth
      ? [{ id: bot.id, name: bot.name }]
      : [];
  });
}

/** How many moved Bots still need their key, as a person reads it. */
export function stillToSetKey(count: number): string {
  return count === 1
    ? "1 Bot from your move needs its key added again"
    : `${count} Bots from your move need their keys added again`;
}

/**
 * The Bots the person's moves left without their key, still without one here.
 *
 * Asked only of OpenBot Cloud (`hostedSignIn`), the one OpenBot that takes a move, as
 * `useMovedApps` asks. The person's Bots are read only where a move listed one, both the ones they
 * see and the ones they hid. Nothing is listed until both reads have answered, and nothing when
 * either fails: a Bot's key can't be said to be missing without reading the Bot.
 */
export function useMovedBotKeys(): MoveNoteBot[] {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const takesMoves = capabilities.data?.hostedSignIn === true;
  const imports = useQuery({
    ...importListQueryOptions(),
    enabled: takesMoves,
  });
  const listed = movedBotsWithoutKey(takesMoves ? (imports.data ?? []) : []);
  const any = listed.length > 0;
  const shown = useQuery({ ...agentListQueryOptions(), enabled: any });
  const hidden = useQuery({ ...agentListQueryOptions(true), enabled: any });
  if (!any || !shown.data || !hidden.data) return [];
  return stillWithoutKey(listed, [...shown.data, ...hidden.data]);
}
