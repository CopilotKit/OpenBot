import { useQuery } from "@tanstack/react-query";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { BotRequest } from "@/lib/api/generated/model";

/**
 * The person's Bots by name, read only while `wanted`: a screen names a helper's request's Bots from
 * it where it doesn't already know them. A Bot they hid is named too. Until it is read, nobody is.
 */
export function useRosterNames(
  wanted: boolean,
): (botId: string) => string | undefined {
  const shown = useQuery({ ...agentListQueryOptions(false), enabled: wanted });
  const hidden = useQuery({ ...agentListQueryOptions(true), enabled: wanted });
  return (botId) =>
    [...(shown.data ?? []), ...(hidden.data ?? [])].find(
      (bot) => bot.id === botId,
    )?.name;
}

/**
 * WHO ASKS A REQUEST, as every surface that shows one says it: the Bot asking, and, where it is a Bot
 * another handed work to, the Bot it came through ("Designer via General Assistant"). The request
 * sits in that second Bot's conversation and dock (`botId`), but it is the first that asks
 * (`askingBotId`), and acts if the person says yes. As the OpenAI Agents SDK names the nested agent
 * whose approval surfaces on the outer run.
 *
 * Which of the person's accounts it acts as is said in its subject where they hold several at the
 * app ("send email from dana@work.example on Gmail"), as the server writes it.
 *
 * A name that isn't known yet is left out, never shown as an id. Undefined when the Bot asking has
 * no name here.
 */
export function askerWords(
  request: Pick<BotRequest, "botId" | "askingBotId">,
  nameOf: (botId: string) => string | undefined,
): string | undefined {
  const asking = nameOf(request.askingBotId) || undefined;
  if (!handedOn(request)) return asking;
  const through = nameOf(request.botId) || undefined;
  return asking && through ? `${asking} via ${through}` : asking;
}

/** Whether a Bot another handed work to asks it, through the Bot the person talks to. */
export function handedOn(
  request: Pick<BotRequest, "botId" | "askingBotId">,
): boolean {
  return Boolean(request.askingBotId) && request.askingBotId !== request.botId;
}
