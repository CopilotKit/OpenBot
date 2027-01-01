import { useId } from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { IconCloud, IconCube } from "@/components/icons";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { providerById } from "@/lib/ai-connection/providers";
import { markFor } from "@/lib/marks";
import {
  MANUAL_MODES,
  type ManualMode,
  type PickerMode,
} from "@/lib/models/picker-mode";
import type { CatalogueConnection, ModelOption } from "@/lib/models/queries";
import { cn } from "@/lib/utils";

/*
 * What the model picker's modes share (model-picker.tsx, All models, and model-picker-simple.tsx,
 * Auto and Simplified): the marks, the way back to the message box, the Auto switch and the choice
 * between the ways to choose.
 */

/** The composer's message box around `inside`, if it is in one. */
export function messageBox(inside: HTMLElement | null): HTMLElement | null {
  return (
    inside
      ?.closest('[data-slot="composer"]')
      ?.querySelector<HTMLElement>(
        '[data-slot="composer-input"] [role="textbox"]',
      ) ?? null
  );
}

/**
 * Which end of the trigger a popup opened from the composer lines up with: the end of the row the
 * trigger sits nearer. The compact composer has the picker on the left, after the plus, and home's
 * on the right, beside send, so the popup grows across the message box either way and never hangs
 * past its side. Lined up with the trigger's far end, a trigger that names its model pushed the
 * popup out past the box's left side on a wide window.
 */
export function composerAlign(trigger: HTMLElement | null): "start" | "end" {
  const composer = trigger?.closest('[data-slot="composer"]');
  if (!trigger || !composer) return "end";
  const row = composer.getBoundingClientRect();
  const at = trigger.getBoundingClientRect();
  return at.left + at.width / 2 < row.left + row.width / 2 ? "start" : "end";
}

/**
 * A model's mark, or a plain model icon where its maker has none vendored (a gateway's own alias,
 * such as `fast`), so no row starts with an empty gap. The icon is the app's, never a stand-in
 * drawn for somebody's brand; see `shared/marks/README.md`.
 */
export function ModelMark({
  model,
  className = "size-3.5",
}: {
  model: ModelOption;
  className?: string;
}) {
  return markFor(model.vendor) ? (
    <HarnessMark
      className={className}
      id={model.vendor ?? null}
      name={model.label}
    />
  ) : (
    <IconCube
      aria-hidden
      className={cn(className, "shrink-0 text-muted-foreground")}
    />
  );
}

/**
 * What stands for a connection on a button with no room for its name (the providers rail in All
 * models, the providers row in Simplified): its provider's mark, or a cloud for a server of your
 * own. A provider whose owner gives no mark we may use (Google Gemini, Grok, Amazon Bedrock:
 * shared/ai-provider-brands.ts), or one this app doesn't know yet, shows its name in words, as
 * shared/marks/README.md has it: never a mark we drew, never the cloud, and never nothing. Drawn
 * as nothing, those buttons were empty squares, and a tester read Gemini and Grok as missing.
 */
export function ConnectionMark({
  connection,
}: {
  connection: CatalogueConnection;
}) {
  const provider = providerById(connection.provider);
  if (provider?.mark && markFor(provider.mark))
    return (
      <HarnessMark className="size-4" id={provider.mark} name={provider.name} />
    );
  if (provider?.id === "openai-compatible")
    return <IconCloud aria-hidden className="size-4 text-muted-foreground" />;
  return (
    <span
      aria-hidden
      className="whitespace-nowrap font-medium text-xs leading-none"
      data-slot="provider-name"
    >
      {provider?.shortName ?? provider?.name ?? connection.provider}
    </span>
  );
}

/**
 * The plus that connects another AI provider, and its tooltip: beside the search in All models, and
 * after the providers in Simplified. It goes straight to the chooser (`useConnectProviderAddress`).
 */
export const CONNECT_MORE = "Connect more providers";

/** The modes, as the picker names them. */
export const MODE_NAMES: Record<PickerMode, string> = {
  auto: "Auto",
  all: "All models",
  simplified: "Simplified",
};

/** What Auto does, under its switch while it is on. */
export const AUTO_SAYS = "OpenBot picks the model.";

/** The Auto switch's name while it is held on, with nothing else to run: what it is and does. */
export const AUTO_HELD_NAME = "Auto · OpenBot picks the model";

/**
 * Auto, at the top of either popup: a switch. On, the popup is this row alone, with what Auto does
 * under it; off, the ways to choose a model unfold beneath it. Pressing it doesn't take the focus from
 * where it is (the search, in All models), so the keys keep working there.
 */
export function AutoRow({
  on,
  offered,
  onAuto,
  className,
}: {
  on: boolean;
  /** Off where there is no default for Auto to follow: several connections and none the default. */
  offered: boolean;
  onAuto: (on: boolean) => void;
  className?: string;
}) {
  const id = useId();
  const said = useId();
  /*
   * HELD ON: Auto is on and there is nothing else to run (one model, or a Bot that hands work out;
   * lib/models/model-control.ts). It stays a switch a screen reader can reach and name, says it is
   * unavailable, and nothing turns it off. Natively disabled, it lost its name and its focus.
   */
  const locked = on && !offered;
  return (
    <div
      className={cn("flex items-center justify-between gap-3", className)}
      data-slot="model-picker-auto"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <Label className="font-medium text-sm" htmlFor={id}>
          {MODE_NAMES.auto}
        </Label>
        {on ? (
          <p className="text-muted-foreground text-xs" id={said}>
            {AUTO_SAYS}
          </p>
        ) : null}
      </div>
      {locked ? (
        <Switch
          aria-disabled="true"
          aria-label={AUTO_HELD_NAME}
          checked
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          id={id}
          onMouseDown={(event) => event.preventDefault()}
          readOnly
        />
      ) : (
        <Switch
          aria-describedby={on ? said : undefined}
          checked={on}
          disabled={!offered}
          id={id}
          onCheckedChange={onAuto}
          onMouseDown={(event) => event.preventDefault()}
        />
      )}
    </div>
  );
}

/**
 * With Auto off, the way to choose: All models or Simplified, as words alone, the one in use
 * underlined (the tabs' `line` look, no fill).
 */
export function ManualModeChoice({
  mode,
  onModeChange,
  className,
}: {
  mode: ManualMode;
  onModeChange: (mode: ManualMode) => void;
  className?: string;
}) {
  return (
    <Tabs
      className={className}
      data-slot="model-picker-mode"
      onValueChange={(next) => {
        if (next !== mode) onModeChange(next as ManualMode);
      }}
      value={mode}
    >
      <TabsList
        aria-label="How to choose a model"
        className="w-full"
        variant="line"
      >
        {MANUAL_MODES.map((one) => (
          <TabsTrigger
            key={one}
            onMouseDown={(event) => event.preventDefault()}
            value={one}
          >
            {MODE_NAMES[one]}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
