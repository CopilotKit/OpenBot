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
import type { ModelPick } from "@/lib/models/effort";
import {
  PICKER_MANUAL_STORAGE_KEY,
  PICKER_MODE_STORAGE_KEY,
} from "@/lib/models/picker-mode";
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
 * SWITCHING PROVIDER IN ONE CONVERSATION STARTS WITH A SECOND PROVIDER, ONE PRESS FROM THE PICKER.
 *
 * Found in dogfooding (a P3): a tester with keys for Anthropic, OpenAI and Gemini found no way to
 * switch provider for one conversation. Simplified, the picker's default, shows a row of providers
 * only once two are connected, and had no way to connect a second; All models had a plus, but it went
 * to the list of providers, a press short of connecting one.
 *
 * So "Connect more providers" is in Simplified too, after the providers (the one in use alone, with
 * one), and both pluses go straight to Settings → AI providers → Connect another AI, in the list the
 * person's runs use (tests/can-connect-providers.test.tsx).
 */

const ORG = "/api/v2/organizations/default";
const originalFetch = globalThis.fetch;
/** What the server says about the person's own AI and the organization's. */
let personal: unknown = null;
let organization: unknown = null;

const EFFORTS = ["low", "medium", "high"];
const option = (id: string, label: string, vendor: string): ModelOption => ({
  id,
  label,
  vendor,
  efforts: EFFORTS,
  defaultEffort: "medium",
});

function connection(
  overrides: Partial<CatalogueConnection> &
    Pick<CatalogueConnection, "id" | "provider" | "default" | "models">,
): CatalogueConnection {
  return {
    owner: "personal",
    login: "api-key",
    source: "openai",
    isDefault: false,
    ready: true,
    problem: null,
    listed: true,
    ...overrides,
  };
}

const ANTHROPIC = connection({
  id: "anthropic",
  provider: "anthropic",
  source: "anthropic",
  isDefault: true,
  default: "claude-sonnet-5-5",
  models: [
    option("claude-opus-5-5", "Claude Opus 5.5", "anthropic"),
    option("claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic"),
    option("claude-haiku-5-5", "Claude Haiku 5.5", "anthropic"),
  ],
});
const OPENAI = connection({
  id: "openai",
  provider: "openai",
  default: "gpt-6.1-terra",
  models: [
    option("gpt-6.2-sol", "GPT-6.2 Sol", "openai"),
    option("gpt-6.1-terra", "GPT-6.1 Terra", "openai"),
    option("gpt-6-luna", "GPT-6 Luna", "openai"),
  ],
});

function catalogue(connections: CatalogueConnection[]): ModelCatalogue {
  return {
    provider: "anthropic",
    source: "anthropic",
    exposure: "all",
    default: ANTHROPIC.default,
    models: ANTHROPIC.models,
    choosable: true,
    connections,
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => {
      const path = new URL(String(input), "http://localhost/").pathname;
      const answer =
        path === `${ORG}/people/me/ai-connection`
          ? personal
          : path === `${ORG}/ai-connection`
            ? organization
            : null;
      return answer === null
        ? Response.json({ error: "not served" }, { status: 404 })
        : Response.json(answer);
    },
    { preconnect: originalFetch.preconnect },
  );
});
beforeEach(() => {
  window.localStorage.removeItem(PICKER_MODE_STORAGE_KEY);
  window.localStorage.removeItem(PICKER_MANUAL_STORAGE_KEY);
  // On OpenBot Cloud, on their own AI: the default case of the dogfooding report.
  personal = { available: true, required: true, uses: "personal" };
  organization = { editable: false };
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** The composer's picker, keeping what is picked, as a conversation does. */
function Composer({
  connections,
  picks = [],
}: {
  connections: CatalogueConnection[];
  picks?: ModelPick[];
}) {
  const [value, setValue] = useState<ModelPick>({
    model: "claude-sonnet-5-5",
    effort: null,
    ...(connections.length > 1 ? { connection: "anthropic" } : {}),
  });
  return (
    <ModelPicker
      catalogue={catalogue(connections)}
      onChange={(pick) => {
        picks.push(pick);
        setValue(pick);
      }}
      value={value}
    />
  );
}

async function openSimplified(view: ReturnType<typeof render>) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /^Model: Medium/ }));
  return { user, popup: await view.findByRole("dialog") };
}

test("Simplified with one provider shows it, and a plus that goes straight to connecting another", async () => {
  const view = render(<Composer connections={[ANTHROPIC]} />, { wrapper });
  const { popup } = await openSimplified(view);
  const providers = await within(popup).findByRole("group", {
    name: "AI providers",
  });
  // The one in use, pressed: the plus beside it reads as another.
  const anthropic = within(providers).getByRole("button", {
    name: /Anthropic|Claude/,
  });
  expect(anthropic.getAttribute("aria-pressed")).toBe("true");
  const plus = within(providers).getByRole("link", {
    name: "Connect more providers",
  });
  // One press to the chooser for their own list, never the list of providers first.
  expect(plus.getAttribute("href")).toBe(
    "/settings/providers/new?owner=personal",
  );
});

test("Simplified with two providers switches between them in this conversation, with the plus after them", async () => {
  // An admin of a self-hosted OpenBot, on the organization's list.
  personal = null;
  organization = { editable: true };
  const picks: ModelPick[] = [];
  const view = render(
    <Composer connections={[ANTHROPIC, OPENAI]} picks={picks} />,
    { wrapper },
  );
  const { user, popup } = await openSimplified(view);
  const providers = await within(popup).findByRole("group", {
    name: "AI providers",
  });
  const buttons = within(providers).getAllByRole("button");
  expect(buttons).toHaveLength(2);
  const plus = await within(providers).findByRole("link", {
    name: "Connect more providers",
  });
  expect(plus.getAttribute("href")).toBe("/settings/providers/new");
  // After the providers, so a new one joins the end of the row.
  expect(
    buttons.every(
      (button) =>
        button.compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  ).toBe(true);

  await user.click(
    within(providers).getByRole("button", { name: /OpenAI|GPT/ }),
  );
  // OpenAI's Medium, on OpenAI's connection: what this conversation saves and its runs use.
  await waitFor(() =>
    expect(picks.at(-1)).toEqual({
      model: "gpt-6.1-terra",
      effort: "medium",
      connection: "openai",
    }),
  );
});

test("All models' plus goes straight to connecting another too", async () => {
  window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
  window.localStorage.setItem(PICKER_MANUAL_STORAGE_KEY, "all");
  const user = userEvent.setup({ document });
  const view = render(<Composer connections={[ANTHROPIC]} />, { wrapper });
  await user.click(view.getByRole("combobox", { name: /^Model: / }));
  const plus = await view.findByRole("link", {
    name: "Connect more providers",
  });
  expect(plus.getAttribute("href")).toBe(
    "/settings/providers/new?owner=personal",
  );
});

test("someone who can't connect a provider, with one, sees no row of providers, as before", async () => {
  personal = { available: false, required: false, uses: "organization" };
  organization = { editable: false };
  const view = render(<Composer connections={[ANTHROPIC]} />, { wrapper });
  const { popup } = await openSimplified(view);
  await waitFor(() =>
    expect(queryClient.isFetching({ queryKey: ["ai-connection"] })).toBe(0),
  );
  expect(
    within(popup).queryByRole("group", { name: "AI providers" }),
  ).toBeNull();
  expect(
    within(popup).queryByRole("link", { name: "Connect more providers" }),
  ).toBeNull();
});
