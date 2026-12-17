import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  addBotConnector,
  updateBotConnectorLevels,
} from "@/lib/api/generated/bot-connectors/bot-connectors";
import type { BotConnectorLevelChange } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  type BotConnector,
  type BotConnectorSummary,
  botConnectorKeys,
} from "./queries";

const FALLBACK = "Couldn't change this connector. Try again.";

/**
 * The connector the server answered, in the cache: its own read, and its row in the Bot's list (the
 * counts the row shows), then every read of the Bot's connectors again behind the screen.
 */
function putConnector(
  queryClient: QueryClient,
  botId: string,
  connector: BotConnector,
) {
  queryClient.setQueryData(
    botConnectorKeys.detail(botId, connector.appId),
    connector,
  );
  queryClient.setQueryData<BotConnectorSummary[]>(
    botConnectorKeys.list(botId),
    (list) =>
      list?.some((row) => row.appId === connector.appId)
        ? list.map((row) =>
            row.appId === connector.appId ? summaryOf(connector) : row,
          )
        : list,
  );
  inBackground(
    queryClient.invalidateQueries({ queryKey: botConnectorKeys.list(botId) }),
  );
}

/** A connector without its actions: the row the Bot's list draws. */
function summaryOf(connector: BotConnector): BotConnectorSummary {
  const { appId, title, logo, description, account, counts } = connector;
  return { appId, title, logo, description, account, counts };
}

/** Set one or more of an app's actions on a Bot to Allowed, Ask first or Off, or back to default. */
export function updateBotConnectorLevelsMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (variables: {
      botId: string;
      appId: string;
      levels: BotConnectorLevelChange[];
    }): Promise<BotConnector> =>
      updateBotConnectorLevels(
        organizationId(),
        variables.botId,
        variables.appId,
        { levels: variables.levels },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (connector, variables) =>
      putConnector(queryClient, variables.botId, connector),
  });
}

/** Add an app the organization turned on to a Bot, every action at its default level. */
export function addBotConnectorMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      botId: string;
      appId: string;
    }): Promise<BotConnector> =>
      addBotConnector(
        organizationId(),
        variables.botId,
        { appId: variables.appId },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't add this connector. Try again." },
      ),
    onSuccess: (connector, variables) =>
      putConnector(queryClient, variables.botId, connector),
  });
}
