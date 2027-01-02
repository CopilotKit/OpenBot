import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  allowedModelsSummary,
  BotAllowedModels,
} from "@/components/bot-admin/allowed-models";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { canEditBot } from "@/lib/bot-admin/can-edit";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useBotTakesModelChoice } from "@/lib/bot-agents/queries";
import { botModelsQueryOptions } from "@/lib/bot-models/queries";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { connectionOf, pickerGroups } from "@/lib/models/connections";
import {
  botDefaultFor,
  effortLabel,
  type ModelPick,
  offeredBotDefault,
  shownEffort,
  shownPick,
} from "@/lib/models/effort";
import {
  type ModelCatalogue,
  type ModelOption,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";

/** What is saved as a Bot's default model: a model, its effort, and with several connections the kind it is on. */
export type DefaultModelChoice = {
  model: string;
  effort: string | null;
  source?: string;
} | null;

/**
 * A Bot's default model, and the choice being made for it: what its row says, and the state of the
 * fields that change it. One editor for Setup's dialog and Bot Admin's Model popover, so the two
 * save the same thing and say it in the same words.
 */
export function useDefaultModelEditor(
  agent: AgentProfile,
  onSave: (defaultModel: DefaultModelChoice) => Promise<unknown>,
) {
  const eligible = useBotTakesModelChoice(agent);
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: eligible,
  });
  const catalogue = models.data;
  const saved = offeredBotDefault(agent.defaultModel, catalogue);
  const deploymentModel = catalogue?.models.find(
    ({ id }) => id === catalogue.default,
  );
  const deploymentPick = shownPick(null, catalogue);
  const savedModel = modelOf(catalogue, saved);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ModelPick>();
  const [useDeploymentDefault, setUseDeploymentDefault] = useState(true);
  // A refused save is kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  const [error, setError] = useState<Failure>();

  const open = () => {
    setDraft(undefined);
    setUseDeploymentDefault(
      !agent.defaultModel || Boolean(catalogue && !saved),
    );
    setError(undefined);
    setEditing(true);
  };
  const custom = draft ?? saved ?? deploymentPick;
  /*
   * Only a model its connection lists is saved. A connection that lists nothing (a provider OpenBot
   * no longer offers, as the default) leaves nothing to save until a model is picked.
   */
  const customSelectable =
    custom !== undefined && modelOf(catalogue, custom) !== undefined;
  const changed = useDeploymentDefault
    ? agent.defaultModel !== null
    : customSelectable &&
      (custom.model !== saved?.model || custom.effort !== saved.effort);
  const save = async () => {
    if (!useDeploymentDefault && !customSelectable) return;
    try {
      await onSave(
        useDeploymentDefault || !custom
          ? null
          : botDefaultFor(custom, catalogue),
      );
      setEditing(false);
    } catch (failure) {
      setError(failureOf(failure, "Couldn't save the default model."));
    }
  };
  const deploymentSummary = deploymentModel
    ? modelSummary(deploymentModel, null)
    : undefined;
  const summary = savedModel
    ? modelSummary(savedModel, saved?.effort ?? null)
    : agent.defaultModel && catalogue
      ? "The chosen model isn't available. New conversations use OpenBot's default."
      : (agent.defaultModel?.model ??
        (deploymentSummary
          ? `OpenBot's default · ${deploymentSummary}`
          : "OpenBot's default"));
  /** The model alone, for a row that has room for a value and not a sentence. */
  const shortSummary = savedModel
    ? modelSummary(savedModel, saved?.effort ?? null)
    : agent.defaultModel && catalogue
      ? "Not available"
      : (agent.defaultModel?.model ?? "OpenBot's default");

  return {
    eligible,
    models,
    catalogue,
    custom,
    changed,
    deploymentSummary,
    summary,
    shortSummary,
    editing,
    error,
    open,
    close: () => setEditing(false),
    save,
    useDeploymentDefault,
    chooseDeploymentDefault: (yes: boolean) => {
      setUseDeploymentDefault(yes);
      setError(undefined);
    },
    pick: (pick: ModelPick) => {
      setDraft({
        ...pick,
        effort:
          modelOf(catalogue, pick)?.defaultEffort === pick.effort
            ? null
            : pick.effort,
      });
      setError(undefined);
    },
  };
}

export type DefaultModelEditor = ReturnType<typeof useDefaultModelEditor>;

/** The two choices, OpenBot's default or a model of the Bot's own, and why a save was refused. */
export function DefaultModelFields({
  editor,
  saving,
}: {
  editor: DefaultModelEditor;
  saving: boolean;
}) {
  const sourceField = useId();
  return (
    <>
      <fieldset
        aria-label="Default model options"
        className="grid gap-2"
        disabled={saving}
      >
        <label className={optionClass}>
          <input
            checked={editor.useDeploymentDefault}
            className={radioClass}
            name={sourceField}
            onChange={() => editor.chooseDeploymentDefault(true)}
            type="radio"
          />
          <span className="grid gap-0.5">
            <span className="font-medium">Use OpenBot's default</span>
            {editor.deploymentSummary ? (
              <span className="text-muted-foreground text-xs">
                {editor.deploymentSummary}
              </span>
            ) : null}
          </span>
        </label>
        <div className="grid gap-2 rounded-lg border border-border has-checked:bg-muted">
          <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
            <input
              checked={!editor.useDeploymentDefault}
              className={radioClass}
              name={sourceField}
              onChange={() => editor.chooseDeploymentDefault(false)}
              type="radio"
            />
            <span className="font-medium">Choose a model for this Bot</span>
          </label>
          {!editor.useDeploymentDefault ? (
            <div className="grid gap-1.5 px-3 pb-3">
              <p className="text-muted-foreground text-xs">
                Model and thinking level
              </p>
              <ModelPicker
                allowSingle
                catalogue={editor.catalogue}
                disabled={saving}
                // "Use OpenBot's default" above is how a Bot follows the default.
                offerAuto={false}
                onChange={editor.pick}
                showValue
                value={editor.custom}
              />
              {!editor.catalogue ? (
                <p className="text-sm text-muted-foreground">
                  {editor.models.isError
                    ? loadFailure(
                        editor.models.error,
                        "Couldn't load the models.",
                      )
                    : "Loading models…"}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </fieldset>
      {editor.error ? (
        <p role="alert" className="text-destructive text-sm">
          {failureSaid(editor.error)}
        </p>
      ) : null}
    </>
  );
}

export function DefaultModelSection({
  agent,
  onSave,
  saving,
}: {
  agent: AgentProfile;
  /** What is saved: a model, its effort, and with several connections the kind it is on. */
  onSave: (defaultModel: DefaultModelChoice) => Promise<unknown>;
  saving: boolean;
}) {
  const editor = useDefaultModelEditor(agent, onSave);
  if (!editor.eligible) return null;

  return (
    <PageSection title="Model">
      <PageRows>
        <Item
          size="sm"
          render={
            agent.canManage ? (
              <button type="button" onClick={editor.open} />
            ) : undefined
          }
        >
          <ItemContent>
            <ItemTitle>Default model</ItemTitle>
            <ItemDescription>{editor.summary}</ItemDescription>
          </ItemContent>
          {agent.canManage ? (
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          ) : null}
        </Item>
        <AllowedModelsRow agent={agent} />
      </PageRows>
      {editor.editing ? (
        <Dialog
          open
          onOpenChange={(next) => !next && !saving && editor.close()}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Default model</DialogTitle>
              <DialogDescription>
                New conversations with this Bot start on this model. A
                conversation keeps the model it started on, and a model picked
                in the conversation comes first.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="mt-4 grid gap-3">
              <DefaultModelFields editor={editor} saving={saving} />
            </DialogBody>
            <DialogFooter className="mt-4">
              <Button
                size="sm"
                variant="outline"
                onClick={editor.close}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => void editor.save()}
                disabled={saving || !editor.changed}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </PageSection>
  );
}

/** What a Bot's allowed models are, said over the choice. */
export const ALLOWED_MODELS_SAID =
  "What people can switch to in a conversation, within what your organization and teams allow.";

/**
 * The Bot's allowed models, for whoever may choose them (Bot Admin offered, and the Bot's owner, a Bot
 * admin of it or an admin), or undefined where nothing is offered. Setup's row and Bot settings' row
 * on its Default model page both ask this one rule.
 */
export function useAllowedModels(agent: AgentProfile) {
  const botAdmin = useBotAdmin();
  const offered = botAdmin && canEditBot(agent);
  const models = useQuery({
    ...botModelsQueryOptions(agent.id),
    enabled: offered,
  });
  return offered ? models.data : undefined;
}

/**
 * Allowed models, under Default model (Bot Admin only): a row with the Bot's choice that opens it,
 * drawn the way Default model opens its own. Bot admin's Overview opens the same
 * `BotAllowedModels` from its Model row. Nothing at all where Bot Admin isn't offered.
 */
function AllowedModelsRow({ agent }: { agent: AgentProfile }) {
  const botId = agent.id;
  const models = useAllowedModels(agent);
  const [open, setOpen] = useState(false);
  if (!models) return null;
  return (
    <>
      <Separator />
      <Item
        render={<button type="button" onClick={() => setOpen(true)} />}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>Allowed models</ItemTitle>
          <ItemDescription>{allowedModelsSummary(models)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      {open ? (
        <Dialog open onOpenChange={(next) => !next && setOpen(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Allowed models</DialogTitle>
              <DialogDescription>{ALLOWED_MODELS_SAID}</DialogDescription>
            </DialogHeader>
            <DialogBody className="mt-4 overflow-y-auto">
              <BotAllowedModels
                botId={botId}
                heading={false}
                onSaved={() => setOpen(false)}
              />
            </DialogBody>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

const optionClass =
  "flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2.5 has-checked:bg-muted";
const radioClass = "mt-0.5 size-4 shrink-0 accent-foreground";

/** The model a pick names, on its own connection where several are connected. */
function modelOf(
  catalogue: ModelCatalogue | undefined,
  pick: ModelPick | undefined,
): ModelOption | undefined {
  if (!pick) return undefined;
  const models =
    pickerGroups(catalogue).length > 0
      ? connectionOf(catalogue, pick.connection)?.models
      : catalogue?.models;
  return models?.find(({ id }) => id === pick.model);
}

/** How a default reads in its row: the model, and the thinking level where it shows one. */
function modelSummary(model: ModelOption, effort: string | null) {
  const thinking = shownEffort(model, effort);
  return thinking ? `${model.label} · ${effortLabel(thinking)}` : model.label;
}
