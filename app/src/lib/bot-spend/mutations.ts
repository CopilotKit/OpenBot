import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  deleteBotSpendLimit,
  putBotSpendLimit,
} from "@/lib/api/generated/bot-admin-spend-limit/bot-admin-spend-limit";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type BotSpendRecord, botSpendKeys } from "./queries";

/** The answer is the Bot's spend limit as it now is: the row draws it at once, with no read. */
const keep = (queryClient: QueryClient) => (limit: BotSpendRecord) =>
  queryClient.setQueryData(botSpendKeys.bot(limit.botId), limit);

/**
 * Set a Bot's monthly spend limit, or change the one it has, in US dollars. An admin only: the
 * server refuses anybody else (PERMISSION_DENIED). It holds from the Bot's next conversation or run.
 */
export const setBotSpendLimitMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      botId,
      monthlyLimitUsd,
    }: {
      botId: string;
      monthlyLimitUsd: number;
    }) =>
      putBotSpendLimit(
        organizationId(),
        botId,
        { monthlyLimitUsd },
        { "Idempotency-Key": idempotencyKey() },
      ),
    onSuccess: keep(queryClient),
  });

/** Take a Bot's monthly spend limit away. An admin only. */
export const removeBotSpendLimitMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ botId }: { botId: string }) =>
      deleteBotSpendLimit(organizationId(), botId, {
        "Idempotency-Key": idempotencyKey(),
      }),
    onSuccess: keep(queryClient),
  });
