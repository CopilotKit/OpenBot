import { useLayoutEffect, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconCpu,
  IconPlus,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useConnectProviderAddress } from "@/lib/ai-connection/can-connect";
import { connectionName } from "@/lib/ai-connection/describe";
import { effortLabel, type ModelPick, shownEffort } from "@/lib/models/effort";
import type { ManualMode } from "@/lib/models/picker-mode";
import type {
  CatalogueConnection,
  ModelCatalogue,
  ModelOption,
} from "@/lib/models/queries";
import {
  type ModelSize,
  SIZE_LABELS,
  type SizeStep,
  sizeLadder,
  sizeNamed,
  sizeOf,
  stopFor,
} from "@/lib/models/sizes";
import { cn } from "@/lib/utils";
import { CONTROL_CHEVRON, NAMED_CONTROL } from "./frame";
import {
  AUTO_SAYS,
  AutoRow,
  CONNECT_MORE,
  ConnectionMark,
  composerAlign,
  ManualModeChoice,
  MODE_NAMES,
  ModelMark,
} from "./model-picker-parts";

/** What the trigger says while several connections have no default and nothing is picked. */
const CHOOSE_A_MODEL = "Choose a model";
/** Added to the trigger's name while the connection the next run would use can't run. */
const STOPPED_SAYS = ". Its AI connection can't run now";
/** Where a provider has one model at one effort: the slider has nothing to choose. */
const ONE_SIZE = "There's one size here. Choose All models to pick another.";

/** A model and the effort it runs at, as people read it: "Claude Opus 5.5 · High". */
function described(model: ModelOption, effort: string | null): string {
  const running = shownEffort(model, effort);
  return running ? `${model.label} · ${effortLabel(running)}` : model.label;
}

/**
 * The model a size or Auto runs, under its name, as ChatGPT names its own: quiet text with the
 * maker's mark, and a chevron. Pressing it opens All models, where any model and effort can be
 * picked.
 */
function ModelLine({
  model,
  effort,
  onAll,
}: {
  model: ModelOption;
  effort: string | null;
  onAll: () => void;
}) {
  const line = described(model, effort);
  return (
    <button
      aria-label={`${line}. Show ${MODE_NAMES.all}`}
      className="flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-muted-foreground text-xs outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={onAll}
      onMouseDown={(event) => event.preventDefault()}
      type="button"
    >
      <ModelMark model={model} />
      <span className="min-w-0 truncate">{line}</span>
      <IconChevronRight aria-hidden className="size-3 shrink-0" />
    </button>
  );
}

/** A provider's button and the plus share one look: a square the size of an icon button. */
const PROVIDER_BUTTON =
  "relative flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg px-1 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The row of providers over the slider: one button per connection, the one in use pressed, and, for
 * whoever can connect another AI, a plus after them that goes straight to Settings → AI providers →
 * Connect another AI (`useConnectProviderAddress`), as the plus beside All models' search does.
 *
 * With one connection the row is its mark and the plus, so the way to a second provider is in the
 * picker the person already uses. Simplified is the picker most people see, and it once had no way
 * to another provider: a tester with keys for three providers read it as one provider only. Nothing
 * at all where there is neither a second provider nor a plus. Drawn in the open popup only, so who
 * may connect is asked when the person opens the picker.
 */
function ProviderRow({
  connections,
  inUse,
  onPick,
  offerConnect,
  listed,
}: {
  connections: CatalogueConnection[];
  inUse: string | undefined;
  /** Undefined with one connection: there is no other to switch to. */
  onPick: ((connection: CatalogueConnection) => void) | undefined;
  offerConnect: boolean;
  /** The catalogue lists its connections: a server that keeps several. */
  listed: boolean;
}) {
  const address = useConnectProviderAddress(offerConnect, listed);
  if (connections.length < 2 && address === null) return null;
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap justify-center gap-1 border-0 p-0">
      <legend className="sr-only">AI providers</legend>
      {connections.map((one) => {
        const name = connectionName(one);
        const on = one.id === inUse;
        return (
          <Tooltip key={one.id}>
            <TooltipTrigger
              render={
                <button
                  aria-disabled={one.ready ? undefined : true}
                  aria-label={one.ready ? name : `${name}, can't run now`}
                  aria-pressed={on}
                  className={cn(
                    PROVIDER_BUTTON,
                    on && "bg-muted",
                    !one.ready && "opacity-50",
                  )}
                  onClick={() => onPick?.(one)}
                  type="button"
                />
              }
            >
              <ConnectionMark connection={one} />
            </TooltipTrigger>
            <TooltipContent side="top">
              {one.ready
                ? name
                : (one.problem?.detail ?? `${name} can't run now.`)}
            </TooltipContent>
          </Tooltip>
        );
      })}
      {address === null ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              // A link: it opens a page of its own, and leaves the conversation as a link does.
              <a
                aria-label={CONNECT_MORE}
                className={cn(PROVIDER_BUTTON, "text-muted-foreground")}
                href={address}
              />
            }
          >
            <IconPlus aria-hidden className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="top">{CONNECT_MORE}</TooltipContent>
        </Tooltip>
      )}
    </fieldset>
  );
}

/**
 * The model picker in Auto and Simplified (lib/models/picker-mode.ts), one popup for both, with the
 * Auto switch at its top.
 *
 * AUTO: OpenBot picks. The conversation follows the default model, whatever it becomes: turning Auto
 * on picks that default, which is saved as no pick at all. The popup collapses to the switch and one
 * line, and the trigger says "Auto" alone: no maker, no model. Off, the choice of All models or
 * Simplified unfolds under it.
 *
 * SIMPLIFIED: a slider of five sizes, Extra small to Extra large, on one provider, as ChatGPT draws its
 * thinking slider. The sizes and what each runs are lib/models/sizes.ts. Over the slider, the size and
 * the model it runs, and a row of providers where several are connected, with a plus to connect
 * another (`ProviderRow`); another provider keeps the size. A pick whose model no size runs (one made
 * in All models, one a Bot gave a job, the one model of a server of your own) is called by its model's
 * own name, as the catalogue names it, never by the size of another model it sits nearest, so the
 * model the button names is the one that runs. The slider sits at the nearest size, and moving it
 * picks a size again.
 *
 * In Simplified the trigger says the maker's mark and the size ("Large"); its tooltip and accessible
 * name say the model and effort. Each size the slider settles on is picked at once and the popup stays
 * open, so the next is a press away; Esc or a press outside closes it.
 */
export function SimplePicker({
  mode,
  catalogue,
  connections,
  defaultConnection,
  selected,
  selectedConnection,
  effort,
  autoOffered,
  withAuto,
  onAuto,
  onChange,
  onModeChange,
  showValue,
  disabled,
  stopped,
  connectMore,
  className,
  defaultOpen,
  onOpenChange,
}: {
  mode: "auto" | "simplified";
  catalogue: ModelCatalogue;
  /** Whether the providers row may offer "Connect more providers" (the picker's `connectMore`). */
  connectMore: boolean;
  /** Several connections, the default first; empty with one. */
  connections: CatalogueConnection[];
  defaultConnection?: string;
  /** Undefined only while several connections have no default and nothing is picked. */
  selected: ModelOption | undefined;
  selectedConnection?: string;
  effort: string | null;
  /** Whether there is a default for Auto to follow. */
  autoOffered: boolean;
  /** Whether the Auto switch is drawn at all (the picker's `offerAuto`). */
  withAuto: boolean;
  onAuto: (on: boolean) => void;
  onChange: (pick: ModelPick) => void;
  onModeChange: (mode: ManualMode) => void;
  showValue: boolean;
  disabled?: boolean;
  stopped: boolean;
  className?: string;
  /** Opened at once: the person just chose this mode in the other mode's popup. */
  defaultOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  /** The stop the slider is on while it is dragged, before it settles. */
  const [moving, setMoving] = useState<number | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  /** Which end of the trigger the popup lines up with, measured as it opens (`composerAlign`). */
  const [align, setAlign] = useState<"start" | "end">(
    showValue ? "start" : "end",
  );
  useLayoutEffect(() => {
    if (open) setAlign(showValue ? "start" : composerAlign(trigger.current));
  }, [open, showValue]);

  const grouped = connections.length > 0;
  const connection = grouped
    ? (connections.find(({ id }) => id === selectedConnection) ??
      (selected
        ? undefined
        : connections.find(({ id }) => id === defaultConnection)))
    : undefined;
  const models = grouped
    ? connection?.ready
      ? connection.models
      : []
    : catalogue.models;
  const ladder = sizeLadder(
    models,
    grouped ? connection?.default : catalogue.default,
  );
  const pick = selected ? { model: selected.id, effort } : undefined;
  /** Where the pick sits on the slider: its own step, else the nearest. Never what it is called. */
  const near: ModelSize | undefined =
    ladder && pick ? sizeOf(ladder, pick, models) : undefined;
  /** What the pick is called: a size only where a size runs its model, else its model's own name. */
  const size: ModelSize | undefined =
    ladder && pick ? sizeNamed(ladder, pick, models) : undefined;

  const settled = ladder ? stopFor(ladder, near ?? "medium") : 0;
  const stop = moving ?? settled;
  /** The stop being dragged to, which the heading follows until it settles. */
  const movingTo: SizeStep | undefined =
    moving !== null ? ladder?.steps[moving] : undefined;
  const heading = movingTo
    ? SIZE_LABELS[movingTo.size]
    : size
      ? SIZE_LABELS[size]
      : (selected?.label ?? CHOOSE_A_MODEL);

  const pickStep = (step: SizeStep, on?: string) =>
    onChange({
      model: step.model.id,
      effort: step.effort,
      ...(on ? { connection: on } : {}),
    });

  /** Another provider, at the size in use there: Medium where nothing is picked yet. */
  const pickProvider = (next: CatalogueConnection) => {
    // The provider in use, unless nothing is picked on it yet: then pressing it picks its Medium.
    if (!next.ready || (selected && next.id === connection?.id)) return;
    const there = sizeLadder(next.models, next.default);
    const step = there?.steps[stopFor(there, near ?? "medium")];
    if (step) pickStep(step, next.id);
  };

  const auto = mode === "auto";
  const label = auto
    ? MODE_NAMES.auto
    : size
      ? SIZE_LABELS[size]
      : (selected?.label ?? CHOOSE_A_MODEL);
  const said = selected ? described(selected, effort) : CHOOSE_A_MODEL;
  const tooltip = auto
    ? `${MODE_NAMES.auto}. ${AUTO_SAYS}`
    : size
      ? `${SIZE_LABELS[size]} · ${said}`
      : said;
  const name = auto
    ? `Model: ${MODE_NAMES.auto}`
    : selected
      ? `Model: ${size ? `${SIZE_LABELS[size]}, ` : ""}${said}`
      : CHOOSE_A_MODEL;
  const providers = connections.length > 1;
  const toAll = () => onModeChange("all");

  return (
    <Popover
      onOpenChange={(next) => {
        setMoving(null);
        setOpen(next);
        onOpenChange(next);
      }}
      open={open}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label={`${name}${stopped ? STOPPED_SAYS : ""}`}
              className={cn(
                showValue
                  ? "min-w-0 w-full justify-start gap-2 px-3 font-normal"
                  : cn(
                      NAMED_CONTROL,
                      "h-8 gap-1.5 px-2 font-normal text-muted-foreground",
                    ),
                className,
              )}
              data-slot="composer-model"
              disabled={disabled}
              ref={trigger}
              render={
                <Button
                  size={showValue ? "default" : "sm"}
                  type="button"
                  variant={showValue ? "outline" : "ghost"}
                />
              }
            >
              {stopped ? (
                <IconAlertTriangle
                  aria-hidden
                  className="size-4 shrink-0 text-destructive"
                />
              ) : auto ? null : selected ? (
                <ModelMark className="size-4" model={selected} />
              ) : (
                <IconCpu aria-hidden className="size-4 shrink-0" />
              )}
              <span
                data-slot="composer-model-name"
                className={cn(
                  "min-w-0 truncate text-left",
                  showValue && "flex-1",
                )}
              >
                {label}
              </span>
              <IconChevronDown aria-hidden className={CONTROL_CHEVRON} />
            </PopoverTrigger>
          }
        />
        <TooltipContent side="top">{tooltip}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align={align}
        className="w-80 gap-4 p-3"
        // The page's 16px gutter on a phone, as the list's popup keeps it, not Base UI's 5px.
        collisionPadding={16}
        data-slot="model-picker-simple"
        // Into the slider, the control this popup is for; Auto, with none, keeps the default.
        initialFocus={() =>
          popup.current?.querySelector<HTMLElement>('input[type="range"]') ??
          true
        }
        ref={popup}
        side={showValue ? "bottom" : "top"}
        sideOffset={8}
      >
        {withAuto ? (
          <AutoRow offered={autoOffered} on={auto} onAuto={onAuto} />
        ) : null}
        {auto ? null : (
          <>
            <ManualModeChoice
              className={withAuto ? "border-t pt-3" : undefined}
              mode="simplified"
              onModeChange={onModeChange}
            />
            <ProviderRow
              connections={
                providers
                  ? connections
                  : // One connection: its mark alone, in use, so the plus beside it reads as "another".
                    catalogue.connections?.length === 1
                    ? catalogue.connections
                    : []
              }
              inUse={
                providers ? connection?.id : catalogue.connections?.[0]?.id
              }
              listed={catalogue.connections !== undefined}
              offerConnect={connectMore}
              onPick={providers ? pickProvider : undefined}
            />
            <div className="flex flex-col items-center gap-1 text-center">
              <PopoverTitle className="font-semibold text-base">
                {heading}
              </PopoverTitle>
              {movingTo ? (
                <ModelLine
                  effort={movingTo.effort}
                  model={movingTo.model}
                  onAll={toAll}
                />
              ) : selected ? (
                <ModelLine effort={effort} model={selected} onAll={toAll} />
              ) : null}
            </div>
            {ladder ? (
              <div className="flex flex-col gap-2 pb-1">
                <Slider
                  aria-label="Model size"
                  disabled={disabled || ladder.oneSize}
                  getAriaValueText={(_, value) =>
                    SIZE_LABELS[ladder.steps[value]?.size ?? "medium"]
                  }
                  max={ladder.steps.length - 1}
                  min={0}
                  onValueChange={(value) => setMoving(value as number)}
                  onValueCommitted={(value) => {
                    setMoving(null);
                    const step = ladder.steps[value as number];
                    if (step) pickStep(step, connection?.id);
                  }}
                  step={1}
                  value={stop}
                  variant="steps"
                />
                {ladder.oneSize ? (
                  <p className="text-center text-muted-foreground text-xs">
                    {ONE_SIZE}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
