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

export function DefaultModelSection({
  agent,
  onSave,
  saving,
}: {
  agent: AgentProfile;
  /** What is saved: a model, its effort, and with several connections the kind it is on. */
  onSave: (
    defaultModel: {
      model: string;
      effort: string | null;
      source?: string;
    } | null,
  ) => Promise<unknown>;
  saving: boolean;
}) {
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
  const sourceField = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ModelPick>();
  const [useDeploymentDefault, setUseDeploymentDefault] = useState(true);
  // A refused save is kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  const [error, setError] = useState<Failure>();
  if (!eligible) return null;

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

  return (
    <PageSection title="Model">
      <PageRows>
        <Item
          size="sm"
          render={
            agent.canManage ? (
              <button type="button" onClick={open} />
            ) : undefined
          }
        >
          <ItemContent>
            <ItemTitle>Default model</ItemTitle>
            <ItemDescription>{summary}</ItemDescription>
          </ItemContent>
          {agent.canManage ? (
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          ) : null}
        </Item>
        {canEditBot(agent) ? <AllowedModelsRow botId={agent.id} /> : null}
      </PageRows>
      {editing ? (
        <Dialog
          open
          onOpenChange={(next) => !next && !saving && setEditing(false)}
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
              <fieldset
                aria-label="Default model options"
                className="grid gap-2"
                disabled={saving}
              >
                <label className={optionClass}>
                  <input
                    checked={useDeploymentDefault}
                    className={radioClass}
                    name={sourceField}
                    onChange={() => {
                      setUseDeploymentDefault(true);
                      setError(undefined);
                    }}
                    type="radio"
                  />
                  <span className="grid gap-0.5">
                    <span className="font-medium">Use OpenBot's default</span>
                    {deploymentSummary ? (
                      <span className="text-muted-foreground text-xs">
                        {deploymentSummary}
                      </span>
                    ) : null}
                  </span>
                </label>
                <div className="grid gap-2 rounded-lg border border-border has-checked:bg-muted">
                  <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
                    <input
                      checked={!useDeploymentDefault}
                      className={radioClass}
                      name={sourceField}
                      onChange={() => {
                        setUseDeploymentDefault(false);
                        setError(undefined);
                      }}
                      type="radio"
                    />
                    <span className="font-medium">
                      Choose a model for this Bot
                    </span>
                  </label>
                  {!useDeploymentDefault ? (
                    <div className="grid gap-1.5 px-3 pb-3">
                      <p className="text-muted-foreground text-xs">
                        Model and thinking level
                      </p>
                      <ModelPicker
                        allowSingle
                        catalogue={catalogue}
                        disabled={saving}
                        // "Use OpenBot's default" above is how a Bot follows the default.
                        offerAuto={false}
                        onChange={(pick) => {
                          setDraft({
                            ...pick,
                            effort:
                              modelOf(catalogue, pick)?.defaultEffort ===
                              pick.effort
                                ? null
                                : pick.effort,
                          });
                          setError(undefined);
                        }}
                        showValue
                        value={custom}
                      />
                      {!catalogue ? (
                        <p className="text-sm text-muted-foreground">
                          {models.isError
                            ? loadFailure(
                                models.error,
                                "Couldn't load the models.",
                              )
                            : "Loading models…"}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </fieldset>
              {error ? (
                <p role="alert" className="text-destructive text-sm">
                  {failureSaid(error)}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter className="mt-4">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditing(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => void save()}
                disabled={saving || !changed}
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

/**
 * Allowed models, under Default model (Bot Admin only): a row with the Bot's choice that opens it,
 * drawn the way Default model opens its own. Slice 1's model popover hosts the same
 * `BotAllowedModels` once it lands. Nothing at all where Bot Admin isn't offered.
 */
function AllowedModelsRow({ botId }: { botId: string }) {
  const botAdmin = useBotAdmin();
  const models = useQuery({
    ...botModelsQueryOptions(botId),
    enabled: botAdmin,
  });
  const [open, setOpen] = useState(false);
  if (!botAdmin || !models.data) return null;
  return (
    <>
      <Separator />
      <Item
        render={<button type="button" onClick={() => setOpen(true)} />}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>Allowed models</ItemTitle>
          <ItemDescription>{allowedModelsSummary(models.data)}</ItemDescription>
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
              <DialogDescription>
                What people can switch to in a conversation, within what your
                organization and teams allow.
              </DialogDescription>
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
