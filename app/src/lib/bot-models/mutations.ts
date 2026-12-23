import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { replaceBotModels } from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills";
import type { BotModelsInput } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { whileBotAdmin } from "@/lib/bot-admin/when-off";
import { inBackground } from "@/lib/in-background";
import { type BotAllowedModels, botModelsKeys } from "./queries";

export function replaceBotModelsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      input,
    }: {
      botId: string;
      input: BotModelsInput;
    }): Promise<BotAllowedModels> =>
      whileBotAdmin(() =>
        replaceBotModels(
          organizationId(),
          botId,
          input,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't save which models this Bot may use." },
        ),
      ),
    onSuccess: (models, { botId }) => {
      queryClient.setQueryData(botModelsKeys.detail(botId), models);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: botModelsKeys.detail(botId),
        }),
      );
    },
  });
}
