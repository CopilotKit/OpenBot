import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { type ModelPick, requestFor } from "@/lib/models/effort";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type {
  CatalogueConnection,
  ModelCatalogue,
  ModelOption,
} from "@/lib/models/queries";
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

/*
 * The model picker in Simplified, the default: the trigger says the size, the popup a slider of four
 * sizes on one provider and a row of providers, under an Auto switch and the choice of All models or
 * Simplified, which this browser remembers. What each size runs is lib/models/sizes.ts (tests/model-sizes.test.ts).
 */

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const option = (id: string, label: string, vendor: string): ModelOption => ({
  id,
  label,
  vendor,
  efforts: EFFORTS,
  defaultEffort: "low",
});

const OPENAI_MODELS = [
  option("gpt-6.2-astra", "GPT-6.2 Astra", "openai"),
  option("gpt-6.2-sol", "GPT-6.2 Sol", "openai"),
  option("gpt-6.1-terra", "GPT-6.1 Terra", "openai"),
  option("gpt-6-luna", "GPT-6 Luna", "openai"),
];
const ANTHROPIC_MODELS = [
  option("claude-fable-5-2", "Claude Fable 5.2", "anthropic"),
  option("claude-haiku-5-5", "Claude Haiku 5.5", "anthropic"),
  option("claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic"),
  option("claude-opus-5-5", "Claude Opus 5.5", "anthropic"),
];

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
  models: OPENAI_MODELS,
});
const ANTHROPIC = connection({
  id: "anthropic",
  provider: "anthropic",
  source: "claude",
  default: "claude-sonnet-5-5",
  models: ANTHROPIC_MODELS,
});

const CATALOGUE: ModelCatalogue = {
  provider: "openai",
  source: "chatgpt",
  exposure: "all",
  default: OPENAI.default,
  models: OPENAI.models,
  choosable: true,
  connections: [OPENAI, ANTHROPIC],
};

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => window.localStorage.removeItem(PICKER_MODE_STORAGE_KEY));
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** The composer's picker, keeping what is picked, as a conversation does. */
function Composer({ picks }: { picks: ModelPick[] }) {
  const [value, setValue] = useState<ModelPick>({
    model: "gpt-6.1-terra",
    effort: null,
    connection: "openai",
  });
  return (
    <ModelPicker
      catalogue={CATALOGUE}
      // No "Connect more providers": it asks the server who may connect one.
      connectMore={false}
      onChange={(pick) => {
        picks.push(pick);
        setValue(pick);
      }}
      value={value}
    />
  );
}

/** The slider's `input`: Base UI keeps its thumb hidden until it has measured, which happy-dom never does. */
function slider(popup: HTMLElement): HTMLInputElement {
  const input = popup.querySelector<HTMLInputElement>('input[type="range"]');
  if (!input) throw new Error("no slider");
  return input;
}

test("Simplified is the default: the trigger says the maker and the size, and names the model", () => {
  const view = render(<Composer picks={[]} />, { wrapper });
  // Terra is OpenAI's Medium line; the pick runs it at its own default effort.
  view.getByRole("button", { name: "Model: Medium, GPT-6.1 Terra · Low" });
  expect(view.queryByRole("combobox")).toBeNull();
});

test("the slider picks a size, and another provider keeps it", async () => {
  const picks: ModelPick[] = [];
  const user = userEvent.setup({ document });
  const view = render(<Composer picks={picks} />, { wrapper });
  await user.click(view.getByRole("button", { name: /^Model: Medium/ }));
  const popup = await view.findByRole("dialog");
  expect(within(popup).getByText("Medium")).toBeTruthy();

  const size = slider(popup);
  expect(size.getAttribute("aria-label")).toBe("Model size");
  expect(size.getAttribute("aria-valuetext")).toBe("Medium");
  size.focus();
  await user.keyboard("{ArrowRight}");
  await waitFor(() =>
    expect(picks.at(-1)).toEqual({
      model: "gpt-6.2-sol",
      effort: "high",
      connection: "openai",
    }),
  );
  await waitFor(() =>
    view.getByRole("button", { name: "Model: Large, GPT-6.2 Sol · High" }),
  );

  const providers = within(popup).getByRole("group", { name: "AI providers" });
  await user.click(
    within(providers).getByRole("button", { name: /Anthropic|Claude/ }),
  );
  await waitFor(() =>
    expect(picks.at(-1)).toEqual({
      model: "claude-opus-5-5",
      effort: "high",
      connection: "anthropic",
    }),
  );
});

test("Auto is a switch at the top; under it, All models and Simplified, in that order", async () => {
  const user = userEvent.setup({ document });
  const view = render(<Composer picks={[]} />, { wrapper });
  await user.click(view.getByRole("button", { name: /^Model: Medium/ }));
  const popup = await view.findByRole("dialog");
  expect(
    within(popup)
      .getByRole("switch", { name: "Auto" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  const tabs = within(
    within(popup).getByRole("tablist", { name: "How to choose a model" }),
  ).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent)).toEqual([
    "All models",
    "Simplified",
  ]);
  expect(
    within(popup)
      .getByRole("tab", { name: "Simplified" })
      .getAttribute("aria-selected"),
  ).toBe("true");
});

test("choosing All models lists every model, in the same popup, and this browser remembers it", async () => {
  const user = userEvent.setup({ document });
  const view = render(<Composer picks={[]} />, { wrapper });
  await user.click(view.getByRole("button", { name: /^Model: Medium/ }));
  const simplified = await view.findByRole("dialog");
  await user.click(within(simplified).getByRole("tab", { name: "All models" }));

  // The list opens in the slider's place, its trigger naming the model and effort.
  await waitFor(() =>
    view.getByRole("combobox", { name: "Model: GPT-6.1 Terra, thinking: Low" }),
  );
  await view.findByPlaceholderText("Search models");
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe("all");

  // And back.
  await user.click(view.getByRole("tab", { name: "Simplified" }));
  await waitFor(() => view.getByRole("button", { name: /^Model: Medium/ }));
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe(
    "simplified",
  );
});

/*
 * A Bot's own default, whole: a model on a connection at an effort. Auto picked the model alone, at
 * its own effort and on the default connection, so a conversation with a Bot whose default thinks
 * High was pinned at the model's own effort (saved as a pick, no longer following), and a Bot whose
 * default is on another connection had no Auto at all.
 */
function BotComposer({
  botDefault,
  start,
  picks,
}: {
  botDefault: ModelPick;
  start: ModelPick;
  picks: ModelPick[];
}) {
  const [value, setValue] = useState<ModelPick>(start);
  return (
    <ModelPicker
      catalogue={CATALOGUE}
      connectMore={false}
      defaultModel={botDefault.model}
      defaultPick={botDefault}
      onChange={(pick) => {
        picks.push(pick);
        setValue(pick);
      }}
      value={value}
    />
  );
}

test("Auto follows a Bot's default on another connection: it shows as Auto, and turning it on picks that default whole", async () => {
  const botDefault: ModelPick = {
    model: "claude-opus-5-5",
    effort: "high",
    connection: "anthropic",
  };
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "auto");
  const following = render(
    <BotComposer botDefault={botDefault} picks={[]} start={botDefault} />,
    { wrapper },
  );
  // Following the Bot's default: Auto.
  following.getByRole("button", { name: "Model: Auto" });
  following.unmount();

  // Pinned to another model, Auto is off; on, it goes back to the Bot's default as it is.
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "simplified");
  const picks: ModelPick[] = [];
  const user = userEvent.setup({ document });
  const view = render(
    <BotComposer
      botDefault={botDefault}
      picks={picks}
      start={{ model: "gpt-6.2-sol", effort: "high", connection: "openai" }}
    />,
    { wrapper },
  );
  await user.click(view.getByRole("button", { name: /^Model: Large/ }));
  const popup = await view.findByRole("dialog");
  const auto = within(popup).getByRole("switch", { name: "Auto" });
  expect(auto.getAttribute("aria-disabled")).not.toBe("true");
  await user.click(auto);
  await waitFor(() => expect(picks.at(-1)).toEqual(botDefault));
  // Saved as no pick, so the conversation keeps following the Bot's default.
  expect(requestFor(botDefault, CATALOGUE, botDefault)).toEqual({
    model: null,
    effort: null,
  });
  await view.findByRole("button", { name: "Model: Auto" });
});

/*
 * A pick is named by the model that runs, never by a size another model has. Seen in real use: a job a
 * Bot gave `stand-in-b-small` (a server of the person's own, beside their OpenAI) said "Extra small"
 * in its composer, a size read off the word "small" in a name its operator chose.
 */
test("a pick whose model no size runs is named by its model, never a size guessed from its name", () => {
  const own = connection({
    id: "litellm",
    provider: "openai",
    source: "gateway",
    login: "endpoint",
    default: "stand-in-b-large",
    // A server of your own: no maker named, no efforts, names its operator chose.
    models: [
      { id: "stand-in-b-large", label: "stand-in-b-large" },
      { id: "stand-in-b-small", label: "stand-in-b-small" },
    ],
  });
  const catalogue: ModelCatalogue = {
    ...CATALOGUE,
    connections: [OPENAI, own],
  };
  const shown = (value: ModelPick) => {
    const view = render(
      <ModelPicker
        catalogue={catalogue}
        connectMore={false}
        onChange={() => {}}
        value={value}
      />,
      { wrapper },
    );
    const button = view.getByRole("button", { name: /^Model: / });
    const said = {
      name: button.getAttribute("aria-label") ?? button.textContent,
      text: button.textContent?.trim(),
    };
    view.unmount();
    return said;
  };

  // The model a Bot gave a job, on a server of the person's own: its own name.
  expect(
    shown({ model: "stand-in-b-small", effort: null, connection: "litellm" }),
  ).toEqual({ name: "Model: stand-in-b-small", text: "stand-in-b-small" });
  // That server's default, its one size: its own name too.
  expect(
    shown({ model: "stand-in-b-large", effort: null, connection: "litellm" }),
  ).toEqual({ name: "Model: stand-in-b-large", text: "stand-in-b-large" });

  // A known maker's model no size runs (an older Sol, picked in All models): its name, not Large.
  const older = option("gpt-6-sol", "GPT-6 Sol", "openai");
  const withOlder: ModelCatalogue = {
    ...CATALOGUE,
    models: [...OPENAI_MODELS, older],
    connections: [{ ...OPENAI, models: [...OPENAI_MODELS, older] }],
  };
  const view = render(
    <ModelPicker
      catalogue={withOlder}
      connectMore={false}
      onChange={() => {}}
      value={{ model: "gpt-6-sol", effort: "high", connection: "openai" }}
    />,
    { wrapper },
  );
  view.getByRole("button", { name: "Model: GPT-6 Sol · High" });
  view.unmount();

  // A size still names a model a size runs: Terra at its own effort is Medium.
  expect(
    shown({ model: "gpt-6.1-terra", effort: null, connection: "openai" }).name,
  ).toBe("Model: Medium, GPT-6.1 Terra · Low");
});

test("Auto keeps the effort of a Bot's default on the default connection", async () => {
  const botDefault: ModelPick = {
    model: "gpt-6.2-astra",
    effort: "high",
    connection: "openai",
  };
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "simplified");
  const picks: ModelPick[] = [];
  const user = userEvent.setup({ document });
  const view = render(
    <BotComposer
      botDefault={botDefault}
      picks={picks}
      start={{ model: "gpt-6-luna", effort: "low", connection: "openai" }}
    />,
    { wrapper },
  );
  await user.click(view.getByRole("button", { name: /^Model: Extra small/ }));
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("switch", { name: "Auto" }));
  await waitFor(() => expect(picks.at(-1)).toEqual(botDefault));
  // Not the model at its own effort (Low), which was saved as a pick of its own.
  expect(requestFor(picks.at(-1) as ModelPick, CATALOGUE, botDefault)).toEqual({
    model: null,
    effort: null,
  });
});

test("Auto puts the conversation back on the default model and collapses the picker to its switch", async () => {
  const picks: ModelPick[] = [];
  const user = userEvent.setup({ document });
  const view = render(<Composer picks={picks} />, { wrapper });
  await user.click(view.getByRole("button", { name: /^Model: Medium/ }));
  const popup = await view.findByRole("dialog");

  // Large first: a pick that isn't the default.
  const size = slider(popup);
  size.focus();
  await user.keyboard("{ArrowRight}");
  await waitFor(() => expect(picks.at(-1)?.model).toBe("gpt-6.2-sol"));

  await user.click(within(popup).getByRole("switch", { name: "Auto" }));
  await waitFor(() =>
    expect(picks.at(-1)).toEqual({
      model: "gpt-6.1-terra",
      effort: null,
      connection: "openai",
    }),
  );
  // The trigger says Auto alone: no maker, no model.
  const trigger = await view.findByRole("button", { name: "Model: Auto" });
  expect(trigger.textContent).toBe("Auto");
  // The popup is the switch and what it does: no tabs, no providers, no slider.
  await waitFor(() => expect(within(popup).queryByRole("tablist")).toBeNull());
  expect(within(popup).getByText("OpenBot picks the model.")).toBeTruthy();
  expect(popup.querySelector('input[type="range"]')).toBeNull();
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe("auto");

  // Off again: back to the way last used, on the default it was left on.
  await user.click(within(popup).getByRole("switch", { name: "Auto" }));
  await view.findByRole("button", {
    name: "Model: Medium, GPT-6.1 Terra · Low",
  });
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe(
    "simplified",
  );
});
