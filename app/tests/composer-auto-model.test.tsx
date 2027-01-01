import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { currentOrganizationId } from "@/lib/organizations/current";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import { catalogueBody, catalogueView } from "./models-api";

await drawHomeWithoutSidebarToggle();

/**
 * THE NEW DESIGN'S MESSAGE BOX ALWAYS HAS ITS MODEL CONTROL, SAYING AUTO WHERE ONE MODEL IS ALL THERE
 * IS (prototype `#models`: in every box's bar, its menu opening on the Auto switch).
 *
 * The bug: the server says a catalogue of one model has nothing to pick (`choosable` false), and the
 * picker drew nothing then, so the box had no model control at all, and a narrow box's + had no
 * Model. The rule is one, shared by every box and its + (`modelControlFor`); this holds it through
 * Home's real box. Today's design, with the switch off, keeps drawing nothing.
 */
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1280,
    height: 900,
  });
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.redesign;
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

const BOT: AgentProfile = {
  id: "general",
  name: "General Assistant",
  packageBotId: "general-assistant",
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: false,
  avatarSeed: "general",
  builtIn: false,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  mine: true,
  roleDescription: "",
  systemOwned: false,
  title: "Title",
  visibility: "private",
};

const SONNET = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5",
  vendor: "anthropic",
  efforts: [],
  defaultEffort: null,
};
const OPUS = {
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
  vendor: "anthropic",
  efforts: [],
  defaultEffort: null,
};

/** How many times the catalogue was answered. */
let served = 0;

/** The catalogue as the server answers it: `choosable` only with two models or more. */
function serve(models: (typeof SONNET)[]) {
  served = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (catalogueView(url) === "offered") {
        served += 1;
        return Response.json(
          catalogueBody({
            provider: "anthropic",
            source: "anthropic",
            exposure: "all",
            default: SONNET.id,
            models,
            choosable: models.length > 1,
            imageModels: [],
            imageModel: null,
          }),
        );
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** Home, with the redesign switch on or off, as the app reads it. */
function renderHome(redesign: boolean) {
  if (redesign) document.documentElement.dataset.redesign = "";
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), [BOT]);
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    redesign,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: redesign,
  } satisfies DeploymentCapabilities);
  const rootRoute = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        validateSearch: HomeRoute.options.validateSearch,
        component: HomeRoute.options.component,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const control = () =>
  document.querySelector<HTMLButtonElement>('[data-slot="composer-model"]');

test("with one model the box's control says Auto, and its menu offers Auto, held on", async () => {
  serve([SONNET]);
  // Whatever way the person last chose in: with one model there is only Auto.
  localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
  const view = renderHome(true);
  await waitFor(() => expect(control()).not.toBeNull());
  const trigger = control();
  if (!trigger) throw new Error("no model control");
  expect(trigger.getAttribute("aria-label")).toBe("Model: Auto");
  expect(trigger.textContent).toBe("Auto");

  const user = userEvent.setup({ document });
  await user.click(trigger);
  const popup = await waitFor(() => {
    const open = document.querySelector<HTMLElement>(
      '[data-slot="model-picker-simple"]',
    );
    if (!open) throw new Error("the menu is not open");
    return open;
  });
  // Held on, named for what it does, so a screen reader hears more than a bare "switch".
  const auto = within(popup).getByRole("switch", {
    name: "Auto · OpenBot picks the model",
  });
  expect(auto.getAttribute("aria-checked")).toBe("true");
  expect(auto.getAttribute("aria-disabled")).toBe("true");
  // Reachable, not natively disabled, and nothing turns it off: a press or a key.
  expect(auto.hasAttribute("disabled")).toBe(false);
  await user.click(auto);
  auto.focus();
  await user.keyboard(" ");
  await user.keyboard("{Enter}");
  expect(auto.getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBe("all");
  expect(control()?.getAttribute("aria-label")).toBe("Model: Auto");
  expect(within(popup).queryByRole("option")).toBeNull();

  // The narrow box's + offers Model too, the design's "options that no longer fit".
  await user.keyboard("{Escape}");
  await user.click(view.getByRole("button", { name: "Message options" }));
  expect(await view.findByRole("menuitem", { name: "Model" })).toBeTruthy();
});

test("with several models the menu lists Auto and the models", async () => {
  serve([SONNET, OPUS]);
  localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
  renderHome(true);
  await waitFor(() => expect(control()).not.toBeNull());
  const trigger = control();
  if (!trigger) throw new Error("no model control");
  const user = userEvent.setup({ document });
  await user.click(trigger);
  const listbox = await waitFor(() => {
    const open = document.querySelector<HTMLElement>('[role="listbox"]');
    if (!open) throw new Error("the menu is not open");
    return open;
  });
  const popup =
    listbox.closest<HTMLElement>('[role="dialog"]') ?? document.body;
  const auto = within(popup).getByRole("switch", { name: "Auto" });
  expect(auto.hasAttribute("disabled")).toBe(false);
  expect(
    within(listbox)
      .getAllByRole("option")
      .map((option) => option.textContent ?? ""),
  ).toEqual([
    expect.stringContaining(SONNET.label),
    expect.stringContaining(OPUS.label),
  ]);
});

/*
 * With nothing chosen, the new design starts on Auto, as the design's `preferences()` opens, and
 * today's on Simplified. A person who chose keeps it (model-picker-mode-account.test.tsx).
 */
test("with several models and no way chosen yet, the new design's box starts on Auto", async () => {
  serve([SONNET, OPUS]);
  renderHome(true);
  await waitFor(() =>
    expect(control()?.getAttribute("aria-label")).toBe("Model: Auto"),
  );
  expect(localStorage.getItem(PICKER_MODE_STORAGE_KEY)).toBeNull();
});

test("with several models and no way chosen yet, today's box starts on Simplified", async () => {
  serve([SONNET, OPUS]);
  renderHome(false);
  await waitFor(() => expect(control()).not.toBeNull());
  const trigger = control();
  if (!trigger) throw new Error("no model control");
  expect(trigger.getAttribute("aria-label")).not.toBe("Model: Auto");
  // Simplified's trigger is a size, not a model or Auto.
  expect(trigger.getAttribute("aria-label")).toMatch(
    /^Model: (Extra small|Small|Medium|Large|Extra large)/,
  );
});

test("with the switch off, one model draws no control, as today", async () => {
  serve([SONNET]);
  const view = renderHome(false);
  await view.findByRole("textbox", { name: "Message" });
  // The catalogue has come, and what it says is drawn: the box is as it will stay.
  await waitFor(() => expect(served).toBeGreaterThan(0));
  await act(async () => {});
  expect(control()).toBeNull();
});
