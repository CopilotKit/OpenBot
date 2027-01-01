/**
 * A NEW BOT STARTS WITH NO APPS. Making a Bot (New Bot) and copying one (Duplicate) ask the server for a Bot with none
 * of the person's connected apps (`connectedApps: "none"` on createBot and duplicateBot), in the same write, as the web
 * app does: the server takes back each app on it as the person's decision. The person gives it an app afterwards, one
 * at a time, on the Bot's page (src/components/app-access-card.tsx, giveBotApp); nothing is ever taken back later.
 *
 * Only to a server that takes the field. createBot's body is a closed object, so an OpenBot from before it refuses the
 * whole create over a field it doesn't know. The field came with the new design's server, which, to a signed-in
 * person, always answers getDeployment's `redesign`, true or false; an older one leaves it out. Without it, the create
 * is sent as before.
 */
import { ORGANIZATION_ID } from "./api";
import { createBot, duplicateBot } from "./api/generated/bots/bots";
import type {
  BotResponse,
  CreateBotRequest,
  Deployment,
} from "./api/generated/model";
import { queries } from "./queries";
import { queryClient } from "./query-client";

/** What a create or a copy adds so the new Bot starts with none of the person's apps, where the server takes it. */
export function startsWithNoApps(
  deployment: Pick<Deployment, "redesign"> | null | undefined,
): { connectedApps?: "none" } {
  return typeof deployment?.redesign === "boolean"
    ? { connectedApps: "none" }
    : {};
}

async function deployment(): Promise<Deployment | undefined> {
  try {
    return await queryClient.fetchQuery(queries.deployment());
  } catch {
    // Not knowing what the server takes, the create goes as an older server takes it.
    return undefined;
  }
}

/** New Bot: the person's fields, starting with no apps where the server takes it. */
export async function createNewBot(
  fields: CreateBotRequest,
): Promise<BotResponse> {
  return createBot(ORGANIZATION_ID, {
    ...fields,
    ...startsWithNoApps(await deployment()),
  });
}

/** Duplicate: a private copy of a Bot, starting with no apps where the server takes it. */
export async function duplicateNewBot(botId: string): Promise<BotResponse> {
  const body = startsWithNoApps(await deployment());
  return body.connectedApps
    ? duplicateBot(ORGANIZATION_ID, botId, body)
    : duplicateBot(ORGANIZATION_ID, botId);
}
