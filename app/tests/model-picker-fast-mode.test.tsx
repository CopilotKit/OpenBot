import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ReplaceModelChoiceBody } from "@/lib/api/generated/models/models.zod";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import { queryClient } from "@/query-client";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
  problemResponse,
} from "./models-api";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);

/*
 * Fast mode in the composer's model picker: OpenAI's faster tier, picked with the model where the
 * model offers it (`speedTiers`), under the efforts, off unless picked (as Claude Code's model menu
 * and Codex's speed picker keep it). `fetch` is a fake of `GET`/`PUT .../model-choices/{id}`: it
 * parses each request with the generated request schema and refuses Fast mode on a model that
 * doesn't offer it, as the server does.
 */

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-6.1-sol",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      speedTiers: ["fast"],
    },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      speedTiers: ["fast"],
    },
    // A fine-tuned model: no Fast mode.
    {
      id: "ft:gpt-6.1-sol:acme",
      label: "Acme Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
};

const originalFetch = globalThis.fetch;
let saved: Record<string, ConversationModel> = {};
let writes: Record<string, unknown>[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      if (catalogueView(url) === "offered")
        return Response.json(catalogueBody(catalogue));
      const channelId = modelChoiceConversation(url.pathname);
      if (!channelId)
        return Response.json({ error: "not served" }, { status: 404 });
      if (init?.method === "PUT") {
        const asked = ReplaceModelChoiceBody.parse(
          JSON.parse(String(init.body)),
        );
        writes.push(asked);
        const runs = catalogue.models.find(
          (option) => option.id === (asked.model ?? catalogue.default),
        );
        if (asked.speedTier === "fast" && !runs?.speedTiers?.includes("fast"))
          return problemResponse(
            400,
            "VALIDATION_ERROR",
            "That model has no Fast mode. Pick another one, or standard speed.",
          );
        saved[channelId] = {
          model: asked.model,
          effort: asked.effort,
          ...(asked.speedTier === "fast" ? { speedTier: "fast" } : {}),
        };
      }
      return Response.json(saved[channelId] ?? { model: null, effort: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));
afterEach(() => {
  cleanup();
  queryClient.clear();
  saved = {};
  writes = [];
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

function Conversation() {
  const run = useConversationModel("conversation-a", catalogue);
  return (
    <ModelPicker
      catalogue={catalogue}
      onChange={run.choose}
      saving={run.saving}
      value={run.value}
    />
  );
}

async function openPicker(name: RegExp) {
  const view = render(<Conversation />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name }));
  const popup = await view.findByRole("dialog");
  return { view, user, popup };
}

const speed = (popup: HTMLElement, name: "Standard" | "Fast") =>
  within(popup).queryByRole("option", { name: `Speed: ${name}` });

test("Fast mode is offered under the efforts, off until picked, and picking it saves it with the model", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-sol", effort: "high" };
  const { view, user, popup } = await openPicker(
    /GPT-6\.1 Sol, thinking: High$/,
  );
  expect(speed(popup, "Standard")?.getAttribute("aria-selected")).toBe("true");
  expect(speed(popup, "Fast")?.getAttribute("aria-selected")).toBe("false");

  await user.click(speed(popup, "Fast") as HTMLElement);
  await waitFor(() =>
    expect(writes).toEqual([
      { model: null, effort: "high", speedTier: "fast" },
    ]),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Sol, thinking: High, Fast mode",
    }),
  ).toBeTruthy();
});

test("picking an effort keeps Fast mode, and Standard turns it off", async () => {
  saved["conversation-a"] = {
    model: "gpt-6.1-sol",
    effort: "high",
    speedTier: "fast",
  };
  const first = await openPicker(/Fast mode$/);
  await first.user.click(
    within(first.popup).getByRole("option", { name: "Low" }),
  );
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({
      model: null,
      effort: "low",
      speedTier: "fast",
    }),
  );
  cleanup();
  queryClient.clear();

  const second = await openPicker(/thinking: Low, Fast mode$/);
  await second.user.click(speed(second.popup, "Standard") as HTMLElement);
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({ model: null, effort: "low" }),
  );
  expect(
    await second.view.findByRole("combobox", {
      name: "Model: GPT-6.1 Sol, thinking: Low",
    }),
  ).toBeTruthy();
});

test("a model with no Fast mode offers none, and switching to it drops Fast mode", async () => {
  saved["conversation-a"] = {
    model: "gpt-6.1-terra",
    effort: null,
    speedTier: "fast",
  };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra.*Fast mode$/);
  await user.click(within(popup).getByRole("option", { name: "Acme Sol" }));
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({
      model: "ft:gpt-6.1-sol:acme",
      effort: null,
    }),
  );
  // A model that thinks keeps the popup on its efforts alone: no speeds among them.
  const efforts = await view.findByRole("dialog");
  expect(within(efforts).getByRole("option", { name: "Low" })).toBeTruthy();
  expect(speed(efforts, "Fast")).toBeNull();
  expect(speed(efforts, "Standard")).toBeNull();
});
