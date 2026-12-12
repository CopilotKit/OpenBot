import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import type { Bot } from "@/lib/api/generated/model";
import { LearningPage } from "@/routes/_authed/admin/learning";
import {
  answerBotsPage,
  botListReads,
  idReads,
  largeOrganization,
  listedBot,
} from "./bots-list-server";
import {
  LEARNING,
  learningConfigurationBody,
  learningContract,
  problem,
  requestOf,
  served,
} from "./learning-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin, Automatic learning, in an organization of more Bots than two pages (bots-list-server.ts).
 *
 * Per-Bot participation drew a block for every Bot in the organization, and the picker of whose
 * container to show listed them all, so the page read every Bot, a hundred at a time, before either
 * drew. Now the Bots with a setting of their own come first, read by id, wherever they fall by
 * name; every other Bot follows a page at a time with a search; the picker asks the server as a
 * name is typed; and the settings are still one object saved together.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** A Bot this admin hid from their own list: it still takes part in Learning, so it is listed. */
const hiddenHelper = listedBot("hidden-helper", {
  name: "Hidden Helper",
  hidden: true,
  mine: true,
  withheld: false,
});

function serve(organization: Bot[], settings: Record<string, unknown>) {
  const paths: string[] = [];
  idReads.length = 0;
  const saved: Record<string, unknown>[] = [];
  let current = settings;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      const url = new URL(String(input), "http://openbot.invalid");
      paths.push(`${url.pathname}${url.search}`);
      if (request.path === LEARNING.settings) {
        if (request.method === "PATCH") {
          saved.push(request.body as Record<string, unknown>);
          current = { ...current, ...(request.body as object) };
          return served(
            learningContract.UpdateLearningSettingsResponse,
            learningConfigurationBody({ settings: current }),
          );
        }
        return served(
          learningContract.GetLearningSettingsResponse,
          learningConfigurationBody({ settings: current, automatic: null }),
        );
      }
      const listed = answerBotsPage(input, init, organization);
      if (listed) return listed;
      return problem(
        502,
        "Couldn't reach Learning in the backend. Try again.",
        "LEARNING_UNREACHABLE",
      );
    },
    { preconnect: originalFetch.preconnect },
  );
  return { paths, saved };
}

function page() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: LearningPage }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

test("Bots with a setting come first, the rest a page at a time, and a search finds one past the first page", async () => {
  const { paths, saved } = serve([...largeOrganization(), hiddenHelper], {
    enabled: true,
    defaultTarget: { containerId: "support" },
    // A Bot far down the list by name: on no first page.
    bots: { "ga-200": null },
  });
  const view = page();

  // Its own setting, first, read by id, and named with whose it is.
  const ga200 = await view.findByRole("combobox", {
    name: "General Assistant (Person 200) participation",
  });
  // Saved as left out, which Intelligence 0.18 no longer honours: it reads as the default it learns into.
  expect(ga200.textContent).toMatch(/default/);
  expect(ga200.textContent).not.toContain("Leave out");
  await view.findByLabelText("Assistant 00 (Person 000) participation");

  // Nothing past a first page was read: the shown Bots, by name, once. Hidden ones follow them.
  const lists = () => botListReads(paths);
  expect(lists().length).toBe(1);
  for (const query of lists()) {
    expect(query.get("cursor")).toBeNull();
    expect(query.get("orderBy")).toBe("name");
  }
  // The Bot with a setting, by id.
  expect(idReads).toEqual([{ ids: ["ga-200"], scope: "organization" }]);
  // The Bot with a setting is drawn once, at the top, not again in its place by name.
  expect(
    view.getAllByLabelText("General Assistant (Person 200) participation"),
  ).toHaveLength(1);

  const user = userEvent.setup({ document });
  await user.type(
    view.getByRole("searchbox", { name: "Search Bots" }),
    "zephyr",
  );
  const zephyr = await view.findByRole("combobox", {
    name: "Zephyr Ledger participation",
  });
  expect(lists().at(-1)?.get("search")).toBe("zephyr");

  // A Bot found by searching is set like any other, and Save sends the whole settings together.
  await user.click(zephyr);
  await user.click(
    await view.findByRole("option", { name: "Use a specific container" }),
  );
  fireEvent.click(view.getByRole("button", { name: "Save Learning settings" }));
  await waitFor(() =>
    expect(saved.at(-1)).toEqual({
      enabled: true,
      defaultTarget: { containerId: "support" },
      bots: { "ga-200": null, zephyr: { containerId: "support" } },
    }),
  );
});

/** Each page draws a hundred forms, which takes a while on a busy CI runner. */
const SLOW = { timeout: 10_000 };

test("Show more reads the next page of Bots, and the Bots this admin hid follow the rest", async () => {
  const { paths } = serve([...largeOrganization(), hiddenHelper], {
    enabled: true,
    defaultTarget: { containerId: "support" },
  });
  const view = page();
  await view.findByLabelText(
    "Assistant 00 (Person 000) participation",
    {},
    SLOW,
  );
  expect(
    view.queryByLabelText("General Assistant (Person 100) participation"),
  ).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show more" }));
  await view.findByLabelText(
    "General Assistant (Person 100) participation",
    {},
    SLOW,
  );
  expect(
    botListReads(paths).some((query) => query.get("cursor") !== null),
  ).toBe(true);
  expect(
    view.queryByLabelText("Hidden Helper (yours) participation"),
  ).toBeNull();

  // Every shown Bot read, the hidden ones come after them: a hidden Bot takes part in Learning too.
  fireEvent.click(view.getByRole("button", { name: "Show more" }));
  await view.findByLabelText(
    "General Assistant (Person 200) participation",
    {},
    SLOW,
  );
  fireEvent.click(view.getByRole("button", { name: "Show more" }));
  await view.findByLabelText("Hidden Helper (yours) participation", {}, SLOW);
  expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  const labels = [
    ...document.querySelectorAll("[aria-label$=' participation']"),
  ].map((element) => element.getAttribute("aria-label"));
  expect(labels.at(-1)).toBe("Hidden Helper (yours) participation");
}, 30_000);

test("the container picker searches the server and shows the Bot picked", async () => {
  const { paths } = serve(largeOrganization(), {
    enabled: true,
    defaultTarget: { containerId: "support" },
  });
  const view = page();
  const picker = await view.findByRole("combobox", {
    name: "Show the container for",
  });
  expect(picker.textContent).toMatch(/default/);
  const user = userEvent.setup({ document });
  await user.click(picker);
  await user.type(
    await view.findByRole("combobox", { name: "Search Bots" }),
    "zeph",
  );
  await user.click(await view.findByRole("option", { name: "Zephyr Ledger" }));
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "Show the container for" })
        .textContent,
    ).toContain("Zephyr Ledger"),
  );
  // What it shows is that Bot's: its delivery is read.
  await waitFor(() => expect(paths).toContain(LEARNING.delivery("zephyr")));
  expect(
    botListReads(paths).some(
      (query) => query.get("search") === "zeph" && !query.has("cursor"),
    ),
  ).toBe(true);
});
