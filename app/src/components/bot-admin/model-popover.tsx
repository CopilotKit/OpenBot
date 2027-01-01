import { useMutation, useQuery } from "@tanstack/react-query";
import {
  DefaultModelFields,
  useDefaultModelEditor,
} from "@/components/bot-profile/default-model";
import { IconChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  type BotAllowedModels as BotModels,
  botModelsQueryOptions,
} from "@/lib/bot-models/queries";
import { queryClient } from "@/query-client";
import { BotAllowedModels } from "./allowed-models";

const ROW_DESCRIPTION = "Its default, and what people can switch to.";

/**
 * Overview's Model row, and the popover it opens: the Bot's default model, saved as Setup's
 * Default model saves it (one editor, `useDefaultModelEditor`), and which models people may switch
 * to in a conversation.
 *
 * Allowed models are the Bot's own (`BotAllowedModels`, getBotModels and replaceBotModels): all
 * the models the organization and the person's teams allow, or only the ones ticked. The row says
 * which ("3 models allowed").
 *
 * A popover, not a screen, as the prototype draws it: two short choices beside the row they change,
 * as Claude's and ChatGPT's model menus open where the model is named.
 */
export function ModelRow({ agent }: { agent: AgentProfile }) {
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const editor = useDefaultModelEditor(agent, (defaultModel) =>
    update.mutateAsync({ agentId: agent.id, input: { defaultModel } }),
  );
  const saving = update.isPending;
  const allowed = allowedWords(
    useQuery({ ...botModelsQueryOptions(agent.id), enabled: useBotAdmin() })
      .data,
  );

  // A Bot at an agent of its own picks its model there: the row says so and opens nothing.
  if (!editor.eligible || agent.defaultModel === undefined || !agent.canManage)
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Model</ItemTitle>
          <ItemDescription>{ROW_DESCRIPTION}</ItemDescription>
        </ItemContent>
        <ItemActions className="text-muted-foreground text-sm">
          {editor.eligible ? editor.shortSummary : "Chosen by its agent"}
        </ItemActions>
      </Item>
    );

  return (
    <Popover
      onOpenChange={(open) => {
        if (open) editor.open();
        else if (!saving) editor.close();
      }}
      open={editor.editing}
    >
      {/* The row renders the trigger, not the other way round, so it keeps the row's own marks
       * (`data-slot=item`) and draws as every other row on the page. */}
      <Item
        render={<PopoverTrigger render={<button type="button" />} />}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>Model</ItemTitle>
          <ItemDescription>{ROW_DESCRIPTION}</ItemDescription>
        </ItemContent>
        <ItemActions className="text-sm">
          <span className="text-right" data-slot="row-value">
            {allowed
              ? `${editor.shortSummary} · ${allowed}`
              : editor.shortSummary}
          </span>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <PopoverContent
        align="start"
        className="w-md max-w-(--available-width) gap-3 p-4"
      >
        <PopoverHeader>
          <PopoverTitle>Default model</PopoverTitle>
          <PopoverDescription>
            Used for every new conversation and routine.
          </PopoverDescription>
        </PopoverHeader>
        <DefaultModelFields editor={editor} saving={saving} />
        <div className="flex justify-end gap-2">
          <Button
            disabled={saving}
            onClick={editor.close}
            size="sm"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={saving || !editor.changed}
            onClick={() => void editor.save()}
            size="sm"
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
        <Separator />
        <BotAllowedModels botId={agent.id} />
      </PopoverContent>
    </Popover>
  );
}

/** "All models allowed" or "3 models allowed", from getBotModels; nothing until it is known. */
function allowedWords(models: BotModels | undefined): string | null {
  if (!models?.chosenHere) return null;
  if (models.allowed === "all") return "All models allowed";
  const count = models.models.length;
  return `${count} ${count === 1 ? "model" : "models"} allowed`;
}
