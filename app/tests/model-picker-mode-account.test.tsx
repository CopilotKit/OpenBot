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
import type {
  ModelPickerChoice,
  UserPreferences,
} from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { authKeys } from "@/lib/auth/queries";
import type { ModelPick } from "@/lib/models/effort";
import {
  PICKER_MANUAL_STORAGE_KEY,
  PICKER_MODE_STORAGE_KEY,
} from "@/lib/models/picker-mode";
import { PickerModeAccountSync } from "@/lib/models/picker-mode-account-sync";
import type {
  CatalogueConnection,
  ModelCatalogue,
  ModelOption,
} from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH } from "./accounts-api";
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
 * How the model picker offers models follows the person, on their account. OpenBot Desktop's window
 * forgot what the browser kept whenever its origin changed (a relaunch or an update, connected to an
 * OpenBot elsewhere), and the picker went back to Simplified each time (#openbot-dogfooding,
 * 2026-12-07). These drive the real picker and the real sync as a person does: choose All models,
 * load again with the browser's copy gone, open a second browser signed in as the same person, and
 * use a server from before the account kept it. The API is a fake that answers in the shapes
 * OpenBot's endpoint sends, keeping what is saved as the server does.
 */

const option = (id: string, label: string): ModelOption => ({
  id,
  label,
  vendor: "openai",
  efforts: ["low", "medium", "high"],
  defaultEffort: "low",
});
const OPENAI: CatalogueConnection = {
  id: "openai",
  provider: "openai",
  owner: "personal",
  login: "plan",
  source: "chatgpt",
  isDefault: true,
  ready: true,
  problem: null,
  listed: true,
  default: "gpt-6.1-terra",
  models: [
    option("gpt-6.2-astra", "GPT-6.2 Astra"),
    option("gpt-6.2-sol", "GPT-6.2 Sol"),
    option("gpt-6.1-terra", "GPT-6.1 Terra"),
    option("gpt-6-luna", "GPT-6 Luna"),
  ],
};
const CATALOGUE: ModelCatalogue = {
  provider: "openai",
  source: "chatgpt",
  exposure: "all",
  default: OPENAI.default,
  models: OPENAI.models,
  choosable: true,
  connections: [OPENAI],
};

const alice = {
  id: "alice",
  name: "Alice Park",
  email: "alice@example.com",
  role: "user" as const,
  onboarding: null,
};

/** What a server from before keeps: no `modelPicker` at all. */
const BEFORE: Omit<UserPreferences, "modelPicker"> = {
  messageListEmphasis: "thread",
  selfHostBannerDismissed: true,
  dismissedNotices: [],
  narration: null,
  skin: "openbot",
  proactive: "on",
};

type Sent = { method: string; body: unknown };
const originalFetch = globalThis.fetch;
let sent: Sent[];
/** The account the fake server keeps, as it answers it. */
let account: Record<string, unknown>;
/** Whether the fake server is one from before `modelPicker`, which refuses it. */
let older: boolean;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  window.localStorage.clear();
  sent = [];
  older = false;
  account = { ...BEFORE, modelPicker: null };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      const method = init?.method ?? "GET";
      if (path !== PREFERENCES_PATH)
        return Response.json({ error: "not served" }, { status: 404 });
      if (method === "GET") return Response.json(account);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push({ method, body });
      // A server from before refuses a preference it doesn't know (additionalProperties: false).
      if (older && "modelPicker" in body)
        return Response.json(
          { title: "Invalid request", status: 400 },
          { status: 400 },
        );
      account = { ...account, ...body };
      return Response.json(account);
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  document.documentElement.removeAttribute("data-redesign");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The composer's picker, keeping what is picked, under the signed-in boundary's sync. */
function Composer() {
  const [value, setValue] = useState<ModelPick>({
    model: "gpt-6.1-terra",
    effort: null,
    connection: "openai",
  });
  return (
    <ModelPicker
      catalogue={CATALOGUE}
      connectMore={false}
      onChange={setValue}
      value={value}
    />
  );
}

/** A page load, signed in: what was cached in memory is gone; the browser's storage is as left. */
function load() {
  cleanup();
  queryClient.clear();
  queryClient.setQueryData(authKeys.currentUser(), alice);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PickerModeAccountSync />
      <Composer />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

const ALL_MODELS = { name: "Model: GPT-6.1 Terra, thinking: Low" };
const SIMPLIFIED = { name: /^Model: Medium/ };

async function chooseAllModels(view: ReturnType<typeof load>["view"]) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", SIMPLIFIED));
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("tab", { name: "All models" }));
  await waitFor(() => view.getByRole("combobox", ALL_MODELS));
}

/** Wait until every request the page made has been answered. */
async function settled() {
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

const ALL: ModelPickerChoice = { mode: "all", manualMode: "all" };

test("All models, chosen once, is kept on the account and still there after a load that lost the browser's copy", async () => {
  const first = load();
  await settled();
  await chooseAllModels(first.view);
  await settled();
  expect(sent).toEqual([{ method: "PATCH", body: { modelPicker: ALL } }]);
  expect(account.modelPicker).toEqual(ALL);

  // A reload, with what the browser kept as it was.
  const reloaded = load();
  await waitFor(() => reloaded.view.getByRole("combobox", ALL_MODELS));

  // OpenBot Desktop opened on a new origin: the browser's copy is gone, the account still has it.
  window.localStorage.clear();
  const relaunched = load();
  await waitFor(() => relaunched.view.getByRole("combobox", ALL_MODELS));
  expect(relaunched.view.queryByRole("button", SIMPLIFIED)).toBeNull();
  // And the browser has its copy back, for the next load to open on before the account answers.
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe("all");
  // Drawing the account's choice saves nothing back.
  expect(sent).toHaveLength(1);
});

test("a second browser signed in as the same person opens on All models", async () => {
  account = { ...BEFORE, modelPicker: ALL };
  // A browser that never chose: nothing stored.
  const { view } = load();
  await waitFor(() => view.getByRole("combobox", ALL_MODELS));
  await settled();
  expect(sent).toEqual([]);
});

test("a choice made on another device wins over a different one this browser kept", async () => {
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "simplified");
  window.localStorage.setItem(PICKER_MANUAL_STORAGE_KEY, "simplified");
  account = { ...BEFORE, modelPicker: ALL };
  const { view } = load();
  await waitFor(() => view.getByRole("combobox", ALL_MODELS));
  await settled();
  expect(sent).toEqual([]);
});

test("an account with no choice yet takes the one this browser already made", async () => {
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
  window.localStorage.setItem(PICKER_MANUAL_STORAGE_KEY, "all");
  const { view } = load();
  await waitFor(() => view.getByRole("combobox", ALL_MODELS));
  await settled();
  expect(sent).toEqual([{ method: "PATCH", body: { modelPicker: ALL } }]);
});

test("an account with no choice and a browser with none stays on Simplified, and saves nothing", async () => {
  const { view } = load();
  await settled();
  view.getByRole("button", SIMPLIFIED);
  expect(sent).toEqual([]);
});

/*
 * THE NEW DESIGN STARTS ON AUTO. A person who never chose starts on OpenBot's pick, as the design
 * does (its `preferences()`: Auto unless the Bot has a model of its own). The default is not a
 * choice: it is never kept, on the account or in the browser, so switching designs never costs a
 * person the choice they made, and turning Auto off still opens Simplified.
 */
const AUTO = { name: "Model: Auto" };
/** The new design, as its frame draws it (components/redesign-shell/frame.tsx). */
const drawNewDesign = () =>
  document.documentElement.setAttribute("data-redesign", "");

test("in the new design, a person who never chose starts on Auto, and nothing is kept as a choice", async () => {
  drawNewDesign();
  const { view, user } = load();
  await settled();
  await waitFor(() => view.getByRole("button", AUTO));
  expect(sent).toEqual([]);
  expect(account.modelPicker).toBeNull();
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBeNull();

  // Auto off goes to Simplified, the way to choose where none was used before.
  await user.click(view.getByRole("button", AUTO));
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("switch", { name: "Auto" }));
  await waitFor(() => view.getByRole("button", SIMPLIFIED));
});

test("in the new design, a choice this browser kept is kept: All models or Simplified", async () => {
  drawNewDesign();
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
  window.localStorage.setItem(PICKER_MANUAL_STORAGE_KEY, "all");
  const all = load();
  await waitFor(() => all.view.getByRole("combobox", ALL_MODELS));
  await settled();

  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "simplified");
  window.localStorage.setItem(PICKER_MANUAL_STORAGE_KEY, "simplified");
  account = { ...BEFORE, modelPicker: null };
  const simplified = load();
  await settled();
  await waitFor(() => simplified.view.getByRole("button", SIMPLIFIED));
  expect(simplified.view.queryByRole("button", AUTO)).toBeNull();
});

test("in the new design, a choice kept on the account is drawn over the default, with nothing in this browser", async () => {
  drawNewDesign();
  account = {
    ...BEFORE,
    modelPicker: { mode: "simplified", manualMode: "simplified" },
  };
  const { view } = load();
  await settled();
  await waitFor(() => view.getByRole("button", SIMPLIFIED));
  expect(view.queryByRole("button", AUTO)).toBeNull();
  expect(sent).toEqual([]);
});

test("against a server from before, the choice stays in this browser and is never sent", async () => {
  older = true;
  account = { ...BEFORE };
  const first = load();
  await settled();
  await chooseAllModels(first.view);
  await settled();
  // Nothing the older server would refuse.
  expect(sent).toEqual([]);
  expect(window.localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe("all");

  // A reload keeps it, from the browser, as before.
  const reloaded = load();
  await waitFor(() => reloaded.view.getByRole("combobox", ALL_MODELS));
  await settled();
  expect(sent).toEqual([]);
});

test("a choice made before the account answered is saved once it does, not overwritten by it", async () => {
  account = {
    ...BEFORE,
    modelPicker: { mode: "simplified", manualMode: "simplified" },
  };
  const read = Promise.withResolvers<void>();
  const answer = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") await read.promise;
      return answer(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );
  const { view } = load();
  await chooseAllModels(view);
  expect(sent).toEqual([]);

  await act(async () => read.resolve());
  await settled();
  expect(sent).toEqual([{ method: "PATCH", body: { modelPicker: ALL } }]);
  view.getByRole("combobox", ALL_MODELS);
});

test("a mode the account names that this build doesn't know leaves the picker as it is", async () => {
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
  account = {
    ...BEFORE,
    modelPicker: { mode: "compact", manualMode: "compact" },
  };
  const { view } = load();
  await settled();
  view.getByRole("combobox", ALL_MODELS);
  expect(sent).toEqual([]);
});
