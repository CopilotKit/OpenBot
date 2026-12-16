import { useEffect } from "react";
import { IconBug } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  PREVIEW_EDITIONS,
  type Preview,
  type PreviewEditionId,
} from "@/lib/onboarding/preview";
import type { StepId } from "@/lib/onboarding/steps";

const STEP_NAMES: Record<StepId, string> = {
  welcome: "Welcome",
  about: "About you",
  ai: "Your AI",
  apps: "Your apps",
  preferences: "Your preferences",
  business: "OpenBot for Business",
  task: "First task",
};

const EDITION_ITEMS = Object.fromEntries(
  PREVIEW_EDITIONS.map(({ id, label }) => [id, label]),
) as Record<PreviewEditionId, string>;

export function OpenOnboardingDebugger({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="border-b border-border px-4 py-1.5">
      <Button onClick={onOpen} size="xs" variant="ghost">
        <IconBug aria-hidden data-icon="inline-start" />
        Open onboarding debugger
      </Button>
    </div>
  );
}

/**
 * The dev server's bar over onboarding: which edition to see it as, whether the person already
 * has an AI, which step to show, and the way back to the start or out of the preview. Never in a
 * build (`previewAvailable`).
 */
export function PreviewBar({
  preview,
  hasAi,
  onPreview,
  steps,
  current,
  onStep,
  onLeave,
}: {
  preview: Preview;
  hasAi: boolean;
  onPreview: (preview: Preview) => void;
  steps: StepId[];
  current: StepId;
  onStep: (step: StepId) => void;
  onLeave: () => void;
}) {
  // While it lies over the top of the page, a screen drawn to the top makes room for it.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.onboardingPreview = "";
    return () => {
      delete root.dataset.onboardingPreview;
    };
  }, []);
  const stepItems = Object.fromEntries(
    steps.map((id) => [id, STEP_NAMES[id]]),
  ) as Record<StepId, string>;
  return (
    <div
      aria-label="Onboarding preview"
      className="sticky top-0 z-50 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-background/90 px-4 py-1.5 text-xs text-muted-foreground backdrop-blur"
      data-onboarding-preview=""
      role="toolbar"
    >
      <span className="font-medium text-foreground">Onboarding debugger</span>
      <Select
        items={EDITION_ITEMS}
        onValueChange={(value) => {
          if (value)
            onPreview({ ...preview, edition: value as PreviewEditionId });
        }}
        value={preview.edition}
      >
        <SelectTrigger aria-label="Edition" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PREVIEW_EDITIONS.map(({ id, label }) => (
            <SelectItem key={id} value={id}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the Switch inside is the control. */}
      <label className="flex items-center gap-1.5">
        <Switch
          checked={hasAi}
          disabled={preview.edition === "server"}
          onCheckedChange={(ai) => onPreview({ ...preview, ai })}
          size="sm"
        />
        Has an AI
      </label>
      {current === "ai" ? (
        <label className="flex items-center gap-1.5" htmlFor="preview-sign-in">
          <Switch
            checked={preview.signIn === true}
            id="preview-sign-in"
            onCheckedChange={(signIn) => onPreview({ ...preview, signIn })}
            size="sm"
          />
          Preview sign-in
        </label>
      ) : null}
      <Select
        items={stepItems}
        onValueChange={(value) => {
          if (value) onStep(value as StepId);
        }}
        value={current}
      >
        <SelectTrigger aria-label="Step" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {steps.map((id) => (
            <SelectItem key={id} value={id}>
              {STEP_NAMES[id]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="ml-auto flex items-center gap-1">
        <Button
          onClick={() => steps[0] && onStep(steps[0])}
          size="xs"
          variant="ghost"
        >
          Start over
        </Button>
        <Button onClick={onLeave} size="xs" variant="ghost">
          Leave preview
        </Button>
      </div>
    </div>
  );
}
