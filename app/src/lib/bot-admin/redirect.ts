import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { agentQueryOptions } from "@/lib/agents/queries";
import { administers } from "./access";
import { botAdminOffered } from "./queries";

/** The tab of a Bot in Bot Admin that one of the Bot's own pages became. */
export type BotAdminTabPath =
  | "/bot-admin/$botId"
  | "/bot-admin/$botId/skills"
  | "/bot-admin/$botId/routines"
  | "/bot-admin/$botId/connectors"
  | "/bot-admin/$botId/sharing"
  | "/bot-admin/$botId/activity";

/**
 * For a Bot page's `beforeLoad`: opens the matching tab of the Bot in Bot Admin instead, so every
 * link to the old page (a notification, a card in a conversation, a bookmark) lands on its new
 * home. Only where Bot Admin is offered, and only for whoever sets the Bot up (`administers`);
 * anybody else, and everybody outside Bot Admin's test group, keeps the page exactly as it is.
 * Closed when unsure: a failed read leaves the old page.
 */
export async function openInBotAdmin(
  queryClient: QueryClient,
  agentId: string,
  to: BotAdminTabPath,
  /** What the old page's address carried that the tab reads too (`?open=`, `?file=`). */
  search?: Record<string, string>,
): Promise<void> {
  if (!(await botAdminOffered(queryClient))) return;
  let agent: Awaited<ReturnType<typeof readBot>>;
  try {
    agent = await readBot(queryClient, agentId);
  } catch {
    return;
  }
  if (!administers(agent)) return;
  // The tabs that take a search name it in their own `validateSearch` (`open`, `file`).
  throw redirect({
    to,
    params: { botId: agentId },
    replace: true,
    ...(search ? { search } : {}),
  } as unknown as Parameters<typeof redirect>[0]);
}

function readBot(queryClient: QueryClient, agentId: string) {
  return queryClient.ensureQueryData(agentQueryOptions(agentId));
}
