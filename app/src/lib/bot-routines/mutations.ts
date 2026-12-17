import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  pauseBotRoutineOrTrigger,
  resumeBotRoutineOrTrigger,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers";
import type { BotRoutineItemKind } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { routineKeys } from "@/lib/routines/queries";
import { refreshWhenBotAdminOff } from "./bot-admin-off";
import { type BotRoutineRecord, botRoutineKeys } from "./queries";

const FALLBACK = "Couldn't change it. Try again.";

/**
 * Pause or resume one of a Bot's routines or triggers, whoever set it up. Immediate; there is no
 * save. The server answers the item as it stands now, which the list shows at once; the rest (the
 * Bot's other items, and its owner's own Routines list) is read again in the background.
 */
export function setBotRoutineOnMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      kind: BotRoutineItemKind;
      itemId: string;
      on: boolean;
    }): Promise<BotRoutineRecord> =>
      (
        await (variables.on
          ? resumeBotRoutineOrTrigger
          : pauseBotRoutineOrTrigger)(
          organizationId(),
          variables.botId,
          variables.kind,
          variables.itemId,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).item,
    onSuccess: (item, { botId }) => {
      queryClient.setQueryData<BotRoutineRecord[]>(
        botRoutineKeys.list(botId),
        (items) =>
          items?.map((each) =>
            each.id === item.id && each.kind === item.kind ? item : each,
          ),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: botRoutineKeys.all }),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
    },
    onError: (error: Error) => refreshWhenBotAdminOff(error),
  });
}
