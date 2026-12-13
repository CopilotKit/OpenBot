import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useBotListScope } from "./list-scope";
import { botLabels } from "./owners";
import { agentListQueryOptions } from "./queries";

/**
 * Bot ids to the names people know them by, for the screens that are handed an id: Activity, Audit,
 * approval rules and the computers page.
 *
 * A person never reads an id. A Bot they hid from the sidebar is still theirs and is named; one that
 * is gone reads as {@link GONE_BOT}, the words a conversation uses for the same thing; and until the
 * names arrive a Bot is named nothing rather than its id for a moment. The id stays in the CSV
 * export, which is where somebody reconciling the trail reads it.
 *
 * A name more than one Bot has says whose each is, "General Assistant (Sam Lee)" (`botLabels`):
 * under Admin every person has their own copy of the Bots OpenBot starts with, and their name alone
 * was the same for all of them.
 */
export const GONE_BOT = "A Bot no longer here";

export function useBotNames({
  whose = true,
}: {
  /**
   * False where the person is already named beside the Bot ("Sam Lee · General Assistant"), so
   * the name is the Bot's own.
   */
  whose?: boolean;
} = {}): (botId: string) => string {
  // Under Admin, every Bot in the organization is named (lib/agents/list-scope.tsx).
  const scope = useBotListScope();
  const shown = useQuery(agentListQueryOptions(false, scope));
  const hidden = useQuery(agentListQueryOptions(true, scope));
  // A hidden list that failed to load is no reason to name nobody; the shown list is the roster.
  const settled =
    shown.data !== undefined && (hidden.data !== undefined || hidden.isError);
  // Labelled together, so a hidden Bot and a shown one of the same name are told apart too.
  const names = useMemo(() => {
    const every = [...(shown.data ?? []), ...(hidden.data ?? [])];
    return whose
      ? botLabels(every)
      : new Map(every.map((bot) => [bot.id, bot.name]));
  }, [shown.data, hidden.data, whose]);

  return useCallback(
    (botId: string) => names.get(botId) ?? (settled ? GONE_BOT : ""),
    [names, settled],
  );
}
