import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import { IconCheck, IconCpu } from "@/components/icons";
import { connectionName } from "@/lib/ai-connection/describe";
import { providerRetired } from "@/lib/ai-connection/providers";
import {
  canChoose,
  connectionOf,
  pickerGroups,
} from "@/lib/models/connections";
import {
  effortLabel,
  type ModelPick,
  shownEffort,
  switchModel,
  thinks,
} from "@/lib/models/effort";
import type { CatalogueConnection, ModelOption } from "@/lib/models/queries";
import {
  useConversationModel,
  usePickerCatalogue,
} from "@/lib/models/run-model";
import { cn } from "@/lib/utils";
import { type CardBot, cardBotOf } from "./card-bot";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/*
 * The picker's own model mark, loaded when a model card is drawn. The marks are the vendored SVGs
 * Vite gathers by glob (`@/lib/marks`); every transcript draws the settings cards' registry, and a
 * static import put that glob in every page that can show any settings card, model card or not.
 * In the app the picker has already loaded it with the composer, so it is there at once.
 */
const PickerMark = lazy(() =>
  import("@/components/channels/composer/model-picker-parts").then((parts) => ({
    default: parts.ModelMark,
  })),
);

/** A model's mark, with a space its size kept while the mark loads. */
function ModelMark({ model }: { model: ModelOption }) {
  return (
    <Suspense fallback={<span aria-hidden className="size-3.5 shrink-0" />}>
      <PickerMark model={model} />
    </Suspense>
  );
}

/**
 * `offer_model_choice`: the person's own model picker for this conversation, in the chat.
 *
 * THE PERSON CHOOSES, NEVER THE BOT (David, 6 Dec 2026). The tool on the server only reads; this card
 * is the composer's picker, and a press here saves the pick exactly as the composer does, through the
 * same hook (`useConversationModel`, `replaceModelChoice` as the signed-in person), from the next
 * message on. The card and the composer read the same pick, so a change in one shows in the other at
 * once, and after a reload the card shows what the conversation runs on now, not what it said when
 * the Bot asked.
 *
 * It looks like the picker's All models list, stacked for the chat column as the picker stacks on a
 * phone: the models (under each AI connection's name where there are several), then the chosen
 * model's thinking levels under them. The model the Bot named is marked Suggested; only the person's
 * press picks it.
 *
 * A Bot OpenBot doesn't run picks its own model, so its card says so and offers nothing.
 */

type Offer = {
  conversationId: string | null;
  /** The Bot, with its seed and saved finish where the server sends them. */
  bot: CardBot;
  picksOwnModel: boolean;
  current: {
    model: string;
    label: string;
    effort: string | null;
    connection: string | null;
  } | null;
  models: {
    id: string;
    label: string;
    vendor: string | null;
    efforts: string[];
    defaultEffort: string | null;
    connection: string | null;
    isDefault: boolean;
  }[];
  suggested: {
    model: string;
    effort: string | null;
    connection: string | null;
  } | null;
};

const TITLE = "Model for this conversation";

/** The tool's output as this card reads it, or null when it doesn't read as one. */
export function offerOf(output: Record<string, unknown> | null): Offer | null {
  if (!output || typeof output !== "object") return null;
  const named = output.bot as { name?: unknown } | undefined;
  if (!named || typeof named.name !== "string") return null;
  const bot = cardBotOf(named) ?? { id: "", name: named.name };
  return {
    conversationId:
      typeof output.conversationId === "string" ? output.conversationId : null,
    bot,
    picksOwnModel: output.picksOwnModel === true,
    current: (output.current as Offer["current"]) ?? null,
    models: Array.isArray(output.models)
      ? (output.models as Offer["models"])
      : [],
    suggested: (output.suggested as Offer["suggested"]) ?? null,
  };
}

/** A model and its thinking level, as the picker's trigger says them: "GPT-6.1 Sol · High". */
function said(model: ModelOption | undefined, effort: string | null): string {
  if (!model) return "";
  const level = shownEffort(model, effort);
  return level ? `${model.label} · ${effortLabel(level)}` : model.label;
}

export function OfferModelChoiceCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const offer = state === "done" ? offerOf(output) : null;
  if (state === "done" && offer?.picksOwnModel)
    return (
      <SettingsReadCard
        bot={offer.bot}
        caption="OpenBot doesn't run this Bot, so there's no model to pick here."
        icon={IconCpu}
        state="done"
        title={`${offer.bot.name} picks its own model`}
        wrapTitle
      />
    );
  if (state !== "done" || !offer?.conversationId)
    return (
      <SettingsReadCard
        icon={IconCpu}
        state={state === "done" ? "failed" : state}
        title={TITLE}
        {...(reason ? { reason } : {})}
      />
    );
  return <ModelChoice conversationId={offer.conversationId} offer={offer} />;
}

/** One row of the list: a model, a connection's name over its models, or a thinking level. */
type Row =
  | { kind: "heading"; connection: CatalogueConnection }
  | { kind: "model"; model: ModelOption; connection?: string };

function ModelChoice({
  offer,
  conversationId,
}: {
  offer: Offer;
  conversationId: string;
}) {
  const catalogue = usePickerCatalogue({ conversationId }).data;
  const conversation = useConversationModel(conversationId, catalogue);
  const groups = pickerGroups(catalogue).filter(
    (group) => !providerRetired(group),
  );
  const grouped = groups.length > 0;

  /*
   * The pick, live: the composer's, read from the server. Until both answers are in, the model the
   * Bot's call answered with, so the card never opens empty.
   */
  const value: ModelPick | undefined =
    conversation.value ??
    (offer.current
      ? {
          model: offer.current.model,
          effort: offer.current.effort,
          connection: offer.current.connection,
        }
      : undefined);
  const ready = catalogue !== undefined && conversation.value !== undefined;

  const rows: Row[] = catalogue
    ? grouped
      ? groups.flatMap((connection): Row[] => [
          { kind: "heading", connection },
          ...(connection.ready
            ? connection.models.map(
                (model): Row => ({
                  kind: "model",
                  model,
                  connection: connection.id,
                }),
              )
            : []),
        ])
      : catalogue.models.map((model): Row => ({ kind: "model", model }))
    : offer.models.map(
        (model): Row => ({
          kind: "model",
          model: {
            id: model.id,
            label: model.label,
            ...(model.vendor ? { vendor: model.vendor } : {}),
            efforts: model.efforts,
            ...(model.defaultEffort
              ? { defaultEffort: model.defaultEffort }
              : {}),
          },
          ...(model.connection ? { connection: model.connection } : {}),
        }),
      );

  const fallback = connectionOf(catalogue, null);
  const defaultConnection = grouped ? fallback?.id : undefined;
  const defaultModel =
    conversation.defaultModel ??
    fallback?.default ??
    catalogue?.default ??
    offer.models.find((model) => model.isDefault)?.id;
  const sameConnection = (a?: string | null, b?: string | null) =>
    !grouped || (a ?? defaultConnection) === (b ?? defaultConnection);
  const isSelected = (row: Extract<Row, { kind: "model" }>) =>
    value?.model === row.model.id &&
    sameConnection(row.connection, value.connection);
  const selectedRow = rows.find(
    (row): row is Extract<Row, { kind: "model" }> =>
      row.kind === "model" && isSelected(row),
  );
  const selected = selectedRow?.model;
  const effort = value?.effort ?? null;
  const running = shownEffort(selected, effort) ?? null;
  const suggested = offer.suggested;
  const isSuggested = (row: Extract<Row, { kind: "model" }>) =>
    suggested?.model === row.model.id &&
    sameConnection(row.connection, suggested.connection);

  const choosable = canChoose(catalogue);
  /*
   * Nothing at all to pick: in a conversation of several Bots the server lists only the models every
   * one of them allows, and they may share none. Each then answers on its own default.
   */
  const noModels = catalogue !== undefined && !choosable && rows.length === 0;
  const holding = !ready || conversation.saving || !choosable;
  const pick = (next: ModelPick) => {
    if (holding) return;
    conversation.choose(next);
  };

  // The chosen model in view inside the list, without moving the conversation.
  const list = useRef<HTMLDivElement>(null);
  const chosenId = selected
    ? `${selectedRow?.connection ?? ""}/${selected.id}`
    : null;
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || !chosenId) return;
    const row = box.querySelector<HTMLElement>(
      `[data-model-row="${CSS.escape(chosenId)}"]`,
    );
    if (!row) return;
    // The list is the rows' offset parent (`relative`), so their tops are inside it.
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (
      row.offsetTop + row.offsetHeight >
      box.scrollTop + box.clientHeight
    )
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [chosenId]);

  const now =
    said(selected, effort) ||
    (offer.current
      ? `${offer.current.label}${
          offer.current.effort ? ` · ${effortLabel(offer.current.effort)}` : ""
        }`
      : "");
  const caption = now
    ? `Your next message uses ${now}.`
    : "Pick the model your next message uses.";

  return (
    <SettingsReadCard
      caption={caption}
      icon={IconCpu}
      state="done"
      title={TITLE}
    >
      <div
        className="flex flex-col gap-3"
        data-busy={holding ? "" : undefined}
        data-model-card={conversationId}
      >
        <div
          className="no-scrollbar relative -mx-2.5 max-h-80 overflow-y-auto overscroll-contain"
          ref={list}
        >
          <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
            <legend className="sr-only">Models</legend>
            {rows.map((row) =>
              row.kind === "heading" ? (
                <div
                  className="px-2.5 pt-2.5 pb-1 text-muted-foreground text-xs first:pt-0"
                  data-connection={row.connection.id}
                  key={`heading-${row.connection.id}`}
                >
                  <span className="font-medium">
                    {connectionName(row.connection)}
                  </span>
                  {row.connection.ready ? null : (
                    <p className="pt-1 text-destructive">
                      {row.connection.problem?.detail}
                    </p>
                  )}
                </div>
              ) : (
                <button
                  aria-pressed={isSelected(row)}
                  className={cn(
                    "relative flex min-h-9 w-full cursor-default items-center gap-2.5 rounded-md py-1.5 pr-8 pl-2.5 text-left text-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:pointer-events-none disabled:opacity-50",
                    isSuggested(row) && !isSelected(row) && "bg-muted",
                  )}
                  data-model-row={`${row.connection ?? ""}/${row.model.id}`}
                  data-selected={isSelected(row) ? "" : undefined}
                  data-suggested={isSuggested(row) ? "" : undefined}
                  disabled={!choosable || conversation.saving}
                  key={`${row.connection ?? ""}/${row.model.id}`}
                  onClick={() =>
                    pick({
                      ...switchModel(
                        { model: selected?.id ?? row.model.id, effort },
                        row.model,
                      ),
                      ...(row.connection ? { connection: row.connection } : {}),
                      // The level the Bot suggested, with the model it suggested.
                      ...(isSuggested(row) &&
                      suggested?.effort &&
                      row.model.efforts?.includes(suggested.effort)
                        ? { effort: suggested.effort }
                        : {}),
                    })
                  }
                  type="button"
                >
                  <ModelMark model={row.model} />
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span
                      className="min-w-0 break-words"
                      data-slot="model-name"
                    >
                      {row.model.label}
                    </span>
                    {isSuggested(row) ? (
                      <span className="shrink-0 text-muted-foreground text-xs">
                        Suggested
                      </span>
                    ) : null}
                    {row.model.id === defaultModel &&
                    sameConnection(row.connection, defaultConnection) ? (
                      <span className="ml-auto shrink-0 pr-5 text-muted-foreground text-xs">
                        Default
                      </span>
                    ) : null}
                  </span>
                  {isSelected(row) ? (
                    <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                      <IconCheck aria-hidden className="size-4" />
                    </span>
                  ) : null}
                </button>
              ),
            )}
          </fieldset>
        </div>
        {selected && thinks(selected) ? (
          <div className="-mx-2.5 flex flex-col border-border border-t pt-1.5">
            <div className="flex h-9 items-center gap-2 px-2.5">
              <p className="font-medium text-muted-foreground text-xs">
                Thinking
              </p>
              <span
                aria-hidden
                className="ml-auto min-w-0 truncate text-muted-foreground text-xs"
              >
                {selected.label}
              </span>
            </div>
            <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
              <legend className="sr-only">Thinking</legend>
              {[
                ...(selected.defaultEffort ? [] : [null]),
                ...(selected.efforts ?? []),
              ].map((level) => {
                const on = level === running;
                const tip =
                  suggested?.model === selected.id &&
                  suggested.effort !== null &&
                  suggested.effort === level;
                return (
                  <button
                    aria-pressed={on}
                    className={cn(
                      "relative flex h-9 w-full cursor-default items-center gap-2 rounded-md pr-8 pl-2.5 text-left text-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:pointer-events-none disabled:opacity-50",
                      tip && !on && "bg-muted",
                    )}
                    data-effort-row={level ?? "default"}
                    data-selected={on ? "" : undefined}
                    disabled={!choosable || conversation.saving}
                    key={level ?? "default"}
                    onClick={() =>
                      pick({
                        model: selected.id,
                        effort: level,
                        ...(selectedRow?.connection
                          ? { connection: selectedRow.connection }
                          : {}),
                      })
                    }
                    type="button"
                  >
                    <span className="min-w-0 truncate">
                      {level === null ? "Default" : effortLabel(level)}
                    </span>
                    {tip ? (
                      <span className="shrink-0 text-muted-foreground text-xs">
                        Suggested
                      </span>
                    ) : null}
                    {level !== null && level === selected.defaultEffort ? (
                      <span className="ml-auto shrink-0 pr-5 text-muted-foreground text-xs">
                        Default
                      </span>
                    ) : null}
                    {on ? (
                      <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                        <IconCheck aria-hidden className="size-4" />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </fieldset>
          </div>
        ) : null}
        <p
          aria-live="polite"
          className="text-muted-foreground text-xs"
          data-model-card-note
          data-no-models={noModels ? "" : undefined}
        >
          {conversation.saving
            ? "Saving…"
            : choosable || !catalogue
              ? "Pick a model to switch. Only you can switch it, and it applies from your next message."
              : noModels
                ? "No model is allowed by every Bot here, so each Bot answers on its own default."
                : "There's no other model you can use here."}
        </p>
      </div>
    </SettingsReadCard>
  );
}
