import { useMutation } from "@tanstack/react-query";
import { useId } from "react";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";

const ROW_DESCRIPTION = "Its default, and what people can switch to.";

/**
 * Overview's Model row, and the popover it opens: the Bot's default model, saved as Setup's
 * Default model saves it (one editor, `useDefaultModelEditor`), and which models people may switch
 * to in a conversation.
 *
 * ALLOWED MODELS ARE SHOWN, NOT YET SET. Holding a Bot to some models is enforced by the server
 * with model governance; until then every model OpenBot offers is allowed, so the choice is drawn
 * as it stands and can't be changed, rather than offered and ignored.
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
  const allowedLabel = useId();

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
      <PopoverTrigger
        render={<Item render={<button type="button" />} size="sm" />}
      >
        <ItemContent>
          <ItemTitle>Model</ItemTitle>
          <ItemDescription>{ROW_DESCRIPTION}</ItemDescription>
        </ItemContent>
        <ItemActions className="text-sm">
          <span className="text-right">
            {editor.shortSummary} · All models allowed
          </span>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </PopoverTrigger>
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
        <div className="grid gap-2">
          <div className="grid gap-0.5">
            <p className="font-medium" id={allowedLabel}>
              Allowed models
            </p>
            <p className="text-muted-foreground">
              What people can switch to in a conversation.
            </p>
          </div>
          <RadioGroup aria-labelledby={allowedLabel} disabled value="all">
            <AllowedChoice
              description="Every model OpenBot offers."
              label="All accessible models"
              value="all"
            />
            <AllowedChoice
              description="Choosing some models is coming soon."
              label="Only specific models"
              value="some"
            />
          </RadioGroup>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AllowedChoice({
  label,
  description,
  value,
}: {
  label: string;
  description: string;
  value: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <RadioGroupItem aria-labelledby={id} className="mt-0.5" value={value} />
      <span className="grid gap-0.5">
        <span className="font-medium" id={id}>
          {label}
        </span>
        <span className="text-muted-foreground text-xs">{description}</span>
      </span>
    </div>
  );
}
