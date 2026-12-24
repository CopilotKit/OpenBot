import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ModelPick } from "@/lib/models/effort";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type {
  CatalogueConnection,
  ModelCatalogue,
  ModelOption,
} from "@/lib/models/queries";

/**
 * The composer's model picker in Simplified, on two connections, as a page of its own for
 * model-picker-touch.test.tsx to load in a browser with a touch screen: the real picker in the
 * composer's row, keeping what is picked as a conversation does, and writing each pick where the
 * test can read it (`[data-slot=picked]`).
 */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const option = (id: string, label: string, vendor: string): ModelOption => ({
  id,
  label,
  vendor,
  efforts: EFFORTS,
  defaultEffort: "low",
});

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

const OPENAI = connection({
  id: "openai",
  provider: "openai",
  isDefault: true,
  default: "gpt-6.1-terra",
  models: [
    option("gpt-6.2-astra", "GPT-6.2 Astra", "openai"),
    option("gpt-6.2-sol", "GPT-6.2 Sol", "openai"),
    option("gpt-6.1-terra", "GPT-6.1 Terra", "openai"),
    option("gpt-6-luna", "GPT-6 Luna", "openai"),
  ],
});
const ANTHROPIC = connection({
  id: "anthropic",
  provider: "anthropic",
  source: "claude",
  default: "claude-sonnet-5-5",
  models: [
    option("claude-fable-5-2", "Claude Fable 5.2", "anthropic"),
    option("claude-haiku-5-5", "Claude Haiku 5.5", "anthropic"),
    option("claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic"),
    option("claude-opus-5-5", "Claude Opus 5.5", "anthropic"),
  ],
});

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "chatgpt",
  exposure: "all",
  default: OPENAI.default,
  models: OPENAI.models,
  choosable: true,
  connections: [OPENAI, ANTHROPIC],
};

function Composer() {
  const [pick, setPick] = useState<ModelPick>({
    model: "gpt-6.1-terra",
    effort: null,
    connection: "openai",
  });
  return (
    <div className="flex min-h-svh flex-col justify-end bg-background px-4 pb-24">
      <output className="sr-only" data-slot="picked">
        {JSON.stringify(pick)}
      </output>
      <div
        className="mx-auto w-full max-w-3xl rounded-2xl border bg-card p-3"
        data-slot="composer"
      >
        <textarea
          aria-label="Message"
          className="h-16 w-full resize-none bg-transparent text-sm outline-none"
          placeholder="Ask anything"
        />
        <div className="flex items-center justify-end gap-2">
          <ModelPicker
            catalogue={catalogue}
            connectMore={false}
            onChange={setPick}
            value={pick}
          />
        </div>
      </div>
    </div>
  );
}

// Simplified, with Auto off, as Atai had it.
window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "simplified");
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <Composer />
    </TooltipProvider>,
  );
