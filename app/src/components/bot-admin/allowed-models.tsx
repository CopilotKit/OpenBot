import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { replaceBotModelsMutationOptions } from "@/lib/bot-models/mutations";
import {
  allowlistName,
  type BotAllowedModels as BotModelsAnswer,
  botModelsQueryOptions,
} from "@/lib/bot-models/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  type ModelCatalogue,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { queryClient } from "@/query-client";

type Choice = "all" | "some";

/** One model a person can tick: its allowlist name, what it's called, and the line under it. */
type Row = { name: string; label: string; note: string; isDefault: boolean };

/**
 * The rows to tick: every model the catalogue offers this person, then any model the Bot already
 * allows that the catalogue doesn't list (kept, so a save never drops it unseen). The default is
 * marked, always ticked and can't be unticked.
 */
export function allowedModelRows(
  catalogue: ModelCatalogue | undefined,
  saved: BotModelsAnswer,
): Row[] {
  const fallback = catalogue
    ? allowlistName(catalogue, catalogue.default)
    : null;
  const defaultName = saved.defaultModel ?? fallback;
  const rows: Row[] = (catalogue?.models ?? []).map((model) => {
    const name = allowlistName(catalogue as ModelCatalogue, model.id);
    const isDefault = name === defaultName;
    return {
      name,
      label: model.label,
      note: isDefault ? `${model.id} · default` : model.id,
      isDefault,
    };
  });
  for (const name of saved.models)
    if (!rows.some((row) => row.name === name))
      rows.push({
        name,
        label: name,
        note: name === defaultName ? "default" : "Not offered to you",
        isDefault: name === defaultName,
      });
  return rows;
}

/** How the choice reads in a row that opens it: "All accessible models", "3 models". */
export function allowedModelsSummary(models: BotModelsAnswer): string {
  if (!models.chosenHere) return "Set by the Bot itself";
  if (models.allowed === "all") return "All accessible models";
  const count = models.models.length;
  return `Only ${count} ${count === 1 ? "model" : "models"}`;
}

/**
 * Allowed models (Bot Admin), as the prototype's model popover draws it: whether people may switch
 * to any model the organization and their teams allow, or only the ones ticked. The default model is
 * always allowed. A connected Bot that brings its own model says the list doesn't apply.
 *
 * Self-contained, so slice 1's model popover can host it as it is: it reads and saves on its own.
 */
export function BotAllowedModels({
  botId,
  onSaved,
  heading = true,
}: {
  botId: string;
  onSaved?: () => void;
  /** False where the host already titles it (a dialog called Allowed models): only the choices. */
  heading?: boolean;
}) {
  const saved = useQuery(botModelsQueryOptions(botId));
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const save = useMutation(replaceBotModelsMutationOptions(queryClient));
  const [choice, setChoice] = useState<Choice>();
  const [ticked, setTicked] = useState<ReadonlySet<string>>();
  const ids = useId();

  if (saved.isPending) return null;
  if (saved.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          saved.error,
          "Couldn't load which models this Bot may use. Try again in a moment.",
        )}
      </p>
    );

  const models = saved.data;
  const rows = allowedModelRows(catalogue.data, models);
  const savedChoice: Choice = models.allowed === "all" ? "all" : "some";
  const shownChoice = choice ?? savedChoice;
  const shownTicked =
    ticked ??
    new Set(
      models.allowed === "all"
        ? rows.filter((row) => row.isDefault).map((row) => row.name)
        : models.models,
    );
  const inactive = !models.chosenHere || save.isPending;
  const changed =
    shownChoice !== savedChoice ||
    (shownChoice === "some" &&
      (shownTicked.size !== models.models.length ||
        models.models.some((name) => !shownTicked.has(name))));
  const toggle = (name: string, on: boolean) => {
    const next = new Set(shownTicked);
    if (on) next.add(name);
    else next.delete(name);
    setTicked(next);
  };

  return (
    <section
      aria-label={heading ? undefined : "Allowed models"}
      aria-labelledby={heading ? `${ids}-title` : undefined}
      className="flex flex-col gap-3"
      data-bot-allowed-models=""
    >
      {heading ? (
        <div className="flex flex-col gap-0.5">
          <h3 className="font-medium text-sm" id={`${ids}-title`}>
            Allowed models
          </h3>
          <p className="text-muted-foreground text-sm">
            What people can switch to in a conversation.
          </p>
        </div>
      ) : null}
      {!models.chosenHere ? (
        <p className="text-muted-foreground text-sm" role="status">
          This Bot brings its own model, so this list doesn't apply to it.
        </p>
      ) : null}
      <RadioGroup
        aria-label="Allowed models"
        disabled={inactive}
        onValueChange={(next) => {
          if (next !== "all" && next !== "some") return;
          setChoice(next);
        }}
        value={shownChoice}
      >
        <FieldLabel htmlFor={`${ids}-all`}>
          <Field orientation="horizontal">
            <RadioGroupItem id={`${ids}-all`} value="all" />
            <FieldContent>
              <FieldTitle>All accessible models</FieldTitle>
              <FieldDescription>
                Every model your organization and teams allow.
              </FieldDescription>
            </FieldContent>
          </Field>
        </FieldLabel>
        <FieldLabel htmlFor={`${ids}-some`}>
          <Field orientation="horizontal">
            <RadioGroupItem id={`${ids}-some`} value="some" />
            <FieldContent>
              <FieldTitle>Only specific models</FieldTitle>
              <FieldDescription>Pick which ones.</FieldDescription>
            </FieldContent>
          </Field>
        </FieldLabel>
      </RadioGroup>
      {shownChoice === "some" ? (
        <fieldset
          aria-label="Models people can switch to"
          className="ml-7 flex flex-col divide-y divide-border rounded-lg border border-border"
          disabled={inactive}
        >
          {rows.length === 0 ? (
            <p className="px-3 py-2.5 text-muted-foreground text-sm">
              {catalogue.isError
                ? loadFailure(catalogue.error, "Couldn't load the models.")
                : "No models to pick from yet."}
            </p>
          ) : (
            rows.map((row) => (
              // A row, not a <label>: the checkbox carries its own name, as the organization's
              // allowlist draws it, so a press on the row never reaches it twice.
              <div
                className="flex min-h-10 items-center gap-3 px-3 py-2"
                data-model={row.name}
                key={row.name}
              >
                <Checkbox
                  aria-label={`Allow ${row.label}`}
                  checked={row.isDefault || shownTicked.has(row.name)}
                  disabled={inactive || row.isDefault}
                  onCheckedChange={(on) => toggle(row.name, on === true)}
                />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-sm">
                    {row.label}
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    {row.note}
                  </span>
                </span>
              </div>
            ))
          )}
        </fieldset>
      ) : null}
      {save.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
      {models.chosenHere ? (
        <div className="flex justify-end gap-1.5">
          {changed ? (
            <Button
              disabled={save.isPending}
              onClick={() => {
                setChoice(undefined);
                setTicked(undefined);
                save.reset();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
          ) : null}
          <Button
            disabled={!changed || save.isPending}
            onClick={() =>
              save.mutate(
                {
                  botId,
                  input:
                    shownChoice === "all"
                      ? { allowed: "all" }
                      : {
                          allowed: "some",
                          models: rows
                            .filter(
                              (row) =>
                                row.isDefault || shownTicked.has(row.name),
                            )
                            .map((row) => row.name),
                        },
                },
                {
                  onSuccess: () => {
                    setChoice(undefined);
                    setTicked(undefined);
                    onSaved?.();
                  },
                },
              )
            }
            size="sm"
            type="button"
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
