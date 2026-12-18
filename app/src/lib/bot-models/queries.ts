import { queryOptions } from "@tanstack/react-query";
import { getBotModels } from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills";
import type { BotModels } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { whileBotAdmin } from "@/lib/bot-admin/when-off";
import type { ModelCatalogue } from "@/lib/models/queries";

/**
 * The models people may use with a Bot (Bot Admin): its default, and all the models the organization
 * and their teams allow or only some of them, as getBotModels answers. Models are named as the
 * organization's model allowlist and a team's models name them: provider/model.
 */
export type BotAllowedModels = BotModels;

export const botModelsKeys = {
  all: ["bot-models"] as const,
  detail: (botId: string) => ["bot-models", botId] as const,
};

export function botModelsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botModelsKeys.detail(botId),
    queryFn: async ({ signal }): Promise<BotAllowedModels> =>
      whileBotAdmin(() =>
        getBotModels(organizationId(), botId, {
          signal,
          fallback: "Couldn't load which models this Bot may use.",
        }),
      ),
  });
}

/**
 * A model of the catalogue as the allowlists name it: the catalogue's provider, then the model's id.
 * The same spelling the organization's model allowlist and a team's models use.
 */
export function allowlistName(catalogue: ModelCatalogue, modelId: string) {
  return `${catalogue.provider}/${modelId}`;
}
