import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ModelPick } from "@/lib/models/effort";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { CatalogueConnection, ModelCatalogue } from "@/lib/models/queries";

/**
 * The composer's model picker, as a page of its own for model-picker-phone-layout.test.tsx to
 * bundle and load in a browser: the real picker in the composer's controls row, at its right end
 * where the composer puts it, with a catalogue like a provider's (OpenBot's own model first, taking
 * thinking efforts, and two more).
 */
/*
 * `?thinking=none`: no model takes a thinking effort, so the popup is the models alone, one narrow
 * column, as a team limited to models that don't think sees it.
 */
const thinks = new URLSearchParams(location.search).get("thinking") !== "none";
/** `?fast=1`: the model in use offers Fast mode (OpenAI's faster tier on an API key). */
const fast = new URLSearchParams(location.search).get("fast") === "1";
/** `?at=start`: the picker on the left of the row, after the plus, rather than at its right end. */
const atStart = new URLSearchParams(location.search).get("at") === "start";

/*
 * `?providers=several`: three AI connections down a rail, as the report from a phone had it, the
 * one in use (Claude) listing a model that thinks at five levels among several, and one that can't
 * run. The pick sits halfway down its list, as Claude Opus 5.5 did.
 */
const several =
  new URLSearchParams(location.search).get("providers") === "several";

/*
 * `?providers=every`: one AI connection for every way in, as a tester had them connected: a ChatGPT
 * plan, a Claude plan (the default), a Google Gemini API key, a Grok sign-in, Amazon Bedrock and an
 * OpenAI-compatible address. Three of them have no mark (shared/ai-provider-brands.ts), and the
 * rail drew their buttons empty.
 */
const every = new URLSearchParams(location.search).get("providers") === "every";

function connection(
  overrides: Partial<CatalogueConnection> &
    Pick<CatalogueConnection, "id" | "provider" | "default" | "models">,
): CatalogueConnection {
  return {
    owner: "personal",
    login: "plan",
    source: "chatgpt",
    isDefault: false,
    ready: true,
    problem: null,
    listed: true,
    ...overrides,
  };
}

const OPUS = {
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
  vendor: "anthropic",
  efforts: ["low", "medium", "high", "xhigh", "max"],
  defaultEffort: "medium",
};
const CHATGPT = connection({
  id: "openai",
  provider: "openai",
  isDefault: true,
  default: "gpt-6.2-sol",
  models: [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", vendor: "openai" },
    { id: "gpt-4.1", label: "GPT-4.1", vendor: "openai" },
  ],
});
const CLAUDE = connection({
  id: "anthropic",
  provider: "anthropic",
  source: "claude",
  default: OPUS.id,
  models: [
    { id: "claude-fable-5-2", label: "Claude Fable 5.2", vendor: "anthropic" },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      vendor: "anthropic",
    },
    { id: "claude-haiku-5", label: "Claude Haiku 5", vendor: "anthropic" },
    { id: "claude-opus-5", label: "Claude Opus 5", vendor: "anthropic" },
    OPUS,
    {
      id: "claude-sonnet-4-5",
      label: "Claude Sonnet 4.5",
      vendor: "anthropic",
    },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", vendor: "anthropic" },
  ],
});
const GEMINI = connection({
  id: "google",
  provider: "google",
  login: "api-key",
  source: "gemini",
  ready: false,
  problem: {
    code: "key-refused",
    detail: "Google refuses this key. Save a new one in Settings.",
  },
  default: "gemini-3.1-pro-preview",
  models: [],
});

const EVERY: CatalogueConnection[] = [
  { ...CLAUDE, isDefault: true },
  { ...CHATGPT, isDefault: false },
  connection({
    id: "google",
    provider: "google",
    login: "endpoint",
    source: "google",
    default: "gemini-3.8-flash",
    models: [
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", vendor: "google" },
      { id: "gemini-3.8-pro", label: "Gemini 3.8 Pro", vendor: "google" },
    ],
  }),
  connection({
    id: "xai",
    provider: "xai",
    login: "oauth",
    source: "xai",
    default: "grok-4.7",
    models: [
      { id: "grok-4.7", label: "Grok 4.7", vendor: "xai" },
      { id: "grok-4.3", label: "Grok 4.3", vendor: "xai" },
    ],
  }),
  connection({
    id: "bedrock",
    provider: "bedrock",
    login: "endpoint",
    source: "gateway",
    default: "global.anthropic.claude-sonnet-5-5",
    models: [
      {
        id: "global.anthropic.claude-sonnet-5-5",
        label: "Claude Sonnet 5.5",
        vendor: "anthropic",
      },
    ],
  }),
  connection({
    id: "openai-compatible",
    provider: "openai-compatible",
    login: "endpoint",
    source: "gateway",
    default: "qwen3:32b",
    models: [{ id: "qwen3:32b", label: "qwen3:32b" }],
  }),
];

const catalogue: ModelCatalogue = every
  ? {
      provider: "anthropic",
      source: "claude",
      exposure: "all",
      default: OPUS.id,
      choosable: true,
      models: CLAUDE.models,
      connections: EVERY,
    }
  : several
    ? {
        provider: "openai",
        source: "chatgpt",
        exposure: "all",
        default: "gpt-6.2-sol",
        choosable: true,
        models: CHATGPT.models,
        connections: [CHATGPT, CLAUDE, GEMINI],
      }
    : {
        provider: "openai",
        source: "openai",
        exposure: "allowed",
        default: "gpt-6.1-terra",
        choosable: true,
        models: [
          {
            id: "gpt-6.1-terra",
            label: "GPT-6.1 Terra",
            vendor: "openai",
            ...(thinks
              ? { efforts: ["none", "low", "medium", "high", "xhigh", "max"] }
              : {}),
            ...(fast ? { speedTiers: ["fast"] } : {}),
          },
          { id: "gpt-4.1-mini", label: "GPT-4.1 Mini", vendor: "openai" },
          { id: "gpt-4.1", label: "GPT-4.1", vendor: "openai" },
          // A longer name, as a gateway's alias or a dated release reads.
          {
            id: "claude-sonnet-4-5-20250929",
            label: "Claude Sonnet 4.5 (September 2025)",
            vendor: "anthropic",
          },
        ],
      };

function Composer() {
  const [pick, setPick] = useState<ModelPick>(
    several || every
      ? { model: OPUS.id, effort: "high", connection: CLAUDE.id }
      : { model: "gpt-6.1-terra", effort: null },
  );
  return (
    <div className="flex min-h-svh flex-col justify-end bg-background px-4 pb-24">
      <div
        className="mx-auto w-full max-w-3xl rounded-2xl border bg-card p-3"
        data-slot="composer"
      >
        <div className="h-16 text-muted-foreground text-sm">Ask anything</div>
        {atStart ? (
          // As the composer of home and a new conversation draws it: after the plus, on the left.
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1">
              <span className="size-9 shrink-0" />
              <ModelPicker
                catalogue={catalogue}
                onChange={setPick}
                value={pick}
              />
            </div>
            <span className="size-9 shrink-0" />
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <ModelPicker
              catalogue={catalogue}
              onChange={setPick}
              value={pick}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/*
 * The way the picker offers models (lib/models/picker-mode.ts): All models, the full list of models
 * and efforts, unless `?mode=` names Simplified or Auto.
 */
window.localStorage.setItem(
  PICKER_MODE_STORAGE_KEY,
  new URLSearchParams(location.search).get("mode") ?? "all",
);
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <Composer />
    </TooltipProvider>,
  );
