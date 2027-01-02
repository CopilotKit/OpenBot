import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { connectionName } from "@/lib/ai-connection/describe";
import { AI_PROVIDERS } from "@/lib/ai-connection/providers";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { CatalogueConnection, ModelCatalogue } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);
const { ConnectionMark } = await import(
  "@/components/channels/composer/model-picker-parts"
);

/*
 * EVERY CONNECTED PROVIDER IN THE MODEL PICKER. A tester had a ChatGPT plan, a Claude plan, a
 * Google Gemini API key and a Grok sign-in connected, and the picker's provider rail showed
 * Anthropic and OpenAI alone. Their models were there, but Google Gemini, Grok and Amazon Bedrock
 * have no mark we may use (shared/ai-provider-brands.ts), and the rail's buttons for them drew
 * nothing: an empty square nobody could see to press. Every way in is here (a plan, a provider's
 * own sign-in, an API key, an OpenAI-compatible address), and every provider OpenBot offers.
 */

function connection(
  overrides: Partial<CatalogueConnection> &
    Pick<CatalogueConnection, "id" | "provider" | "login" | "models">,
): CatalogueConnection {
  return {
    owner: "personal",
    source: "gateway",
    isDefault: false,
    ready: true,
    problem: null,
    default: overrides.models[0]?.id ?? "",
    listed: true,
    ...overrides,
  };
}

const EVERY_WAY_IN = [
  connection({
    id: "anthropic",
    provider: "anthropic",
    login: "plan",
    source: "claude",
    isDefault: true,
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", vendor: "anthropic" },
    ],
  }),
  connection({
    id: "openai",
    provider: "openai",
    login: "plan",
    source: "chatgpt",
    models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" }],
  }),
  connection({
    id: "google",
    provider: "google",
    login: "endpoint",
    source: "google",
    models: [
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", vendor: "google" },
    ],
  }),
  connection({
    id: "xai",
    provider: "xai",
    login: "oauth",
    source: "xai",
    models: [{ id: "grok-4.7", label: "Grok 4.7", vendor: "xai" }],
  }),
  connection({
    id: "openai-compatible",
    provider: "openai-compatible",
    login: "endpoint",
    models: [{ id: "qwen3:32b", label: "qwen3:32b" }],
  }),
];

function catalogueOf(connections: CatalogueConnection[]): ModelCatalogue {
  const first = connections[0];
  return {
    provider: "anthropic",
    source: "claude",
    exposure: "all",
    default: first?.default ?? "",
    models: first?.models ?? [],
    choosable: true,
    connections,
  };
}

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Opening the picker asks whether the person may connect another AI: this server serves no answer.
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  window.localStorage.removeItem(PICKER_MODE_STORAGE_KEY);
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** Whether an element draws something a person sees: a picture, or words. */
function drawsSomething(element: Element): boolean {
  return (
    element.querySelector("img[src], svg") !== null ||
    (element.textContent ?? "").trim().length > 0
  );
}

async function openPicker(mode: "all" | "simplified") {
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, mode);
  const view = render(
    <ModelPicker
      catalogue={catalogueOf(EVERY_WAY_IN)}
      onChange={() => {}}
      value={{
        model: "claude-opus-5-5",
        effort: null,
        connection: "anthropic",
      }}
    />,
    { wrapper },
  );
  const user = userEvent.setup({ document });
  // All models' trigger opens a searchable list; Simplified's a popover.
  await user.click(
    view.getByRole(mode === "all" ? "combobox" : "button", {
      name: /^Model:/,
    }),
  );
  const providers = await view.findByRole("group", { name: "AI providers" });
  return { view, user, providers };
}

test("All models: every connected provider has a rail button that draws it, and shows its own models", async () => {
  const { view, user, providers } = await openPicker("all");
  const buttons = within(providers).getAllByRole("button");
  // Each button is named as every screen titles its connection (connectionName), one per way in.
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(
    EVERY_WAY_IN.map((one) => connectionName(one)),
  );
  expect(new Set(buttons.map((b) => b.getAttribute("aria-label"))).size).toBe(
    EVERY_WAY_IN.length,
  );
  expect(
    buttons
      .filter((button) => !drawsSomething(button))
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([]);
  const models = () => view.getByRole("group", { name: "Models" });
  for (const [index, one] of EVERY_WAY_IN.entries()) {
    await user.click(buttons[index] as HTMLElement);
    expect(buttons[index]?.getAttribute("aria-pressed")).toBe("true");
    for (const model of one.models)
      expect(
        within(models()).getByRole("option", {
          name: new RegExp(model.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        }),
      ).toBeTruthy();
  }
});

test("Simplified: every connected provider has a button in the providers row that draws it", async () => {
  const { providers } = await openPicker("simplified");
  const buttons = within(providers).getAllByRole("button");
  expect(buttons).toHaveLength(EVERY_WAY_IN.length);
  expect(
    buttons
      .filter((button) => !drawsSomething(button))
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([]);
});

test("every provider OpenBot offers draws its mark or its name where the picker names it by a mark", () => {
  const blank = AI_PROVIDERS.filter((provider) => {
    const view = render(
      <ConnectionMark
        connection={connection({
          id: provider.id,
          provider: provider.id,
          login: provider.logins[0] ?? "endpoint",
          models: [],
        })}
      />,
    );
    const drawn = drawsSomething(view.container);
    view.unmount();
    return !drawn;
  }).map((provider) => provider.name);
  expect(blank).toEqual([]);
});

test("a provider this app doesn't know yet is drawn by the name the server gives it", () => {
  const view = render(
    <ConnectionMark
      connection={connection({
        id: "mistral",
        provider: "mistral",
        login: "endpoint",
        models: [],
      })}
    />,
  );
  expect(drawsSomething(view.container)).toBe(true);
});
