import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  approveBotAppRequest,
  declineBotAppRequest,
} from "@/lib/api/generated/bot-app-requests/bot-app-requests";
import type {
  AppAccessRequestKind,
  BotAppRequestDecision,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { appAccessKeys } from "@/lib/app-access/queries";
import { botConnectorKeys } from "@/lib/bot-connectors/queries";
import { inBackground } from "@/lib/in-background";
import {
  type BotAppRequestGroup,
  type BotAppRequestInbox,
  botAppRequestKeys,
} from "./queries";

/** The decided group in place: out of what waits, first among what was decided. */
function decided(
  inbox: BotAppRequestInbox | undefined,
  group: BotAppRequestGroup,
): BotAppRequestInbox | undefined {
  if (!inbox) return inbox;
  const same = (each: BotAppRequestGroup) =>
    each.bot.id === group.bot.id &&
    each.appId === group.appId &&
    each.kind === group.kind;
  const waiting = inbox.waiting.filter((each) => !same(each));
  return {
    waiting,
    waitingTotal: Math.max(
      0,
      inbox.waitingTotal - (inbox.waiting.length - waiting.length),
    ),
    handled: [group, ...inbox.handled.filter((each) => !same(each))],
  };
}

/**
 * After a decision: the group moves at once in every read that lists it, then every read it touches
 * is read again behind the screen. The Bot's connectors (an approval adds the app), the admin's
 * request inbox (the same requests, seen from Admin, Apps) and the Bot's apps.
 */
function afterDecision(
  queryClient: QueryClient,
  botId: string,
  decision: BotAppRequestDecision,
) {
  for (const key of [botAppRequestKeys.bot(botId), botAppRequestKeys.every])
    queryClient.setQueryData<BotAppRequestInbox>(key, (inbox) =>
      decided(inbox, decision.group),
    );
  inBackground(
    Promise.all([
      queryClient.invalidateQueries({ queryKey: botAppRequestKeys.all }),
      queryClient.invalidateQueries({ queryKey: botConnectorKeys.list(botId) }),
      queryClient.invalidateQueries({ queryKey: appAccessKeys.inboxes }),
      queryClient.invalidateQueries({ queryKey: appAccessKeys.bot(botId) }),
    ]),
  );
}

type Decide = { botId: string; appId: string; kind?: AppAccessRequestKind };

/**
 * Approve everybody waiting for one app on a Bot: the app is turned on for the organization, added
 * to the Bot with changes set to Ask first, and everybody who asked is told. Only an organization
 * admin may; the server refuses anybody else with its own sentence.
 */
export function approveBotAppRequestMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: Decide): Promise<BotAppRequestDecision> =>
      approveBotAppRequest(
        organizationId(),
        variables.botId,
        {
          appId: variables.appId,
          ...(variables.kind ? { kind: variables.kind } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't approve this request. Try again." },
      ),
    onSuccess: (decision, variables) =>
      afterDecision(queryClient, variables.botId, decision),
  });
}

/** Decline everybody waiting for one app on a Bot, with an optional note they are all told. */
export function declineBotAppRequestMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables: Decide & { note?: string },
    ): Promise<BotAppRequestDecision> => {
      const note = variables.note?.trim();
      return declineBotAppRequest(
        organizationId(),
        variables.botId,
        {
          appId: variables.appId,
          ...(variables.kind ? { kind: variables.kind } : {}),
          ...(note ? { note } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't decline this request. Try again." },
      );
    },
    onSuccess: (decision, variables) =>
      afterDecision(queryClient, variables.botId, decision),
  });
}
