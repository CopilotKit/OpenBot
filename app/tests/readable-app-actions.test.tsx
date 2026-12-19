import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WhatIfAction, WhatIfVocabulary } from "@openbot/shared/what-if";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { PluginBotPage } from "@/components/manage/plugin-bot-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { SkillTools } from "@/components/skills/skill-tools";
import { ActionChips } from "@/components/what-if/action-chips";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { deploymentKeys } from "@/lib/deployment/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  type AppsFixture,
  answerAppsApi,
  seedAppReads,
  type TodayServer,
} from "./apps-api";
import { answerBotsPage, listedBot } from "./bots-list-server";
import catalogues from "./fixtures/composio-action-names.json";
import { settleReactWork } from "./settle-react-work";

/**
 * Every list of an app's actions a person chooses from names each one in words, says what it does,
 * and can be searched.
 *
 * FOUND IN DOGFOODING (9 Dec 2026): a picker listed hundreds of raw action names from connected apps
 * ("AG-UI Tracker: Whoami", "GitHub: Actions download step logs for workflow run job") as one flat
 * list nobody could search. David: "This needs human readable AND explanation." The same class was on
 * Admin: a Bot's per-action switches, the Grant tools dialog and an app's Tools list drew stored
 * names (`GITHUB_DOWNLOAD_WORKFLOW_RUN_LOGS`) over the vendor's paragraph, the skill editor's tool
 * dialog drew "GITHUB DOWNLOAD WORKFLOW RUN LOGS" with no search, and What would happen's Tool chip
 * was a menu of every tool by its stored name. Composio's own action names, as recorded, are the
 * inputs (fixtures/composio-action-names.json).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

type Recorded = { slug: string; name: string };
const APPS = catalogues.apps as Record<string, Recorded[]>;

/** A stored name as an app lists it: `GMAIL_SEND_EMAIL`, `mcp__x__y`, `snake_case`. */
const STORED_NAME = /[A-Za-z\d]_[A-Za-z\d]|\b[A-Z]{2,}_/;

/** A handful of GitHub's real actions, two that read and one that writes. */
const GITHUB = "composio-github";
const githubTool = (
  name: string,
  description: string,
  effect: "read" | "write",
) => ({
  name,
  ref: `${GITHUB}/${name}`,
  description,
  serverId: GITHUB,
  inputSchema: {},
  effect,
  destructive: false,
  grantedTo: [] as string[],
});
const GITHUB_TOOLS = [
  githubTool(
    "GITHUB_DOWNLOAD_WORKFLOW_RUN_LOGS",
    "Tool to download an archive of log files for a workflow run. Use when you need the run's logs.",
    "read",
  ),
  githubTool(
    "GITHUB_GET_THE_AUTHENTICATED_USER",
    "Gets the profile information for the currently authenticated GitHub user, including potentially private details based on user settings.",
    "read",
  ),
  githubTool(
    "GITHUB_CREATE_AN_ISSUE",
    "Creates a new issue in a GitHub repository, requiring the repository to exist and have issues enabled.",
    "write",
  ),
];
const github: TodayServer = {
  id: GITHUB,
  title: "GitHub",
  vendor: "GitHub",
  url: "https://backend.composio.dev/mcp/github",
  summary: "Issues and pull requests.",
  docsUrl: "",
  provenance: "first-party",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: null,
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
  withdrawn: [],
  tools: GITHUB_TOOLS,
};
const apps: AppsFixture = {
  catalogue: [],
  servers: [github],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: true,
  provider: "composio",
  authorizesPerAction: false,
};

const originalFetch = global.fetch;
beforeEach(() => {
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      const bot = answerBotsPage(input, init, [
        listedBot("bot-1", { name: "Helpdesk", mine: true, withheld: false }),
      ]);
      if (bot) return bot;
      if ((init?.method ?? "GET") !== "GET") return Response.json({});
      if (path === ME_PATH)
        return meResponse({
          user: { id: "me", email: "me@example.test", role: "admin" },
        });
      if (path.endsWith("/bots/bot-1/shared-use"))
        return Response.json({ apps: [], pending: [] });
      return (
        answerAppsApi(input, init, apps) ?? new Response(null, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
  apps.servers = [github];
});

function client() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  seedAppReads(queryClient, apps);
  queryClient.setQueryData(pluginKeys.connections(), { connections: [] });
  return queryClient;
}

function drawOnPage(page: () => React.ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: page }),
  });
  return render(
    <QueryClientProvider client={client()}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

/** No stored name anywhere a person reads. */
function noStoredNames(container: HTMLElement) {
  for (const tool of GITHUB_TOOLS)
    expect(container.textContent ?? "").not.toContain(tool.name);
}

describe("under Admin", () => {
  test("a Bot's switches for an app name each action in words with what it does, and its search finds one by its words", async () => {
    const view = drawOnPage(() => (
      <PluginBotPage agentId="bot-1" pluginKey={GITHUB} />
    ));
    const user = userEvent.setup({ document });
    const logs = await view.findByRole("switch", {
      name: "Let Helpdesk call Download workflow run logs",
    });
    expect(logs).toBeTruthy();
    expect(
      view.getByText("Downloads an archive of log files for a workflow run."),
    ).toBeTruthy();
    noStoredNames(view.container);

    await user.type(
      view.getByRole("searchbox", { name: "Search GitHub actions" }),
      "run logs",
    );
    await waitFor(() => expect(view.getAllByRole("switch")).toHaveLength(1));
    expect(
      view.getByRole("switch", {
        name: "Let Helpdesk call Download workflow run logs",
      }),
    ).toBeTruthy();
  });

  test("an app's Tools list and Grant tools name each in words, and Grant tools can be searched", async () => {
    const view = drawOnPage(() => <PluginPage pluginKey={GITHUB} />);
    const user = userEvent.setup({ document });
    expect(await view.findByText("Get the authenticated user")).toBeTruthy();
    noStoredNames(view.container);

    await user.click(await view.findByRole("button", { name: "Grant tools…" }));
    const dialog = await view.findByRole("dialog");
    const ticks = () =>
      ["Reads", "Changes things"].flatMap((name) =>
        within(dialog).queryByRole("group", { name })
          ? within(within(dialog).getByRole("group", { name })).getAllByRole(
              "checkbox",
            )
          : [],
      );
    await waitFor(() => expect(ticks()).toHaveLength(3));
    expect(
      within(dialog).getByRole("checkbox", { name: "Create an issue" }),
    ).toBeTruthy();
    noStoredNames(dialog);

    await user.type(
      within(dialog).getByRole("searchbox", { name: "Search tools to grant" }),
      "authenticated",
    );
    await waitFor(() => expect(ticks()).toHaveLength(1));
    expect(
      within(dialog).getByRole("checkbox", {
        name: "Get the authenticated user",
      }),
    ).toBeTruthy();
  });
});

describe("the skill editor's tools", () => {
  test("an app's dialog names each tool in words with what it does, and a long one has a search", async () => {
    const many = {
      ...github,
      tools: [
        ...GITHUB_TOOLS,
        ...(APPS[GITHUB]
          ?.slice(0, 20)
          .map((action) => githubTool(action.slug, "", "read")) ?? []),
      ],
    };
    // What the server answers too, since the list is read again when the editor opens.
    apps.servers = [many];
    const queryClient = client();
    function Editor() {
      const [selected, setSelected] = useState<string[]>([]);
      return <SkillTools onChange={setSelected} selected={selected} />;
    }
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Editor />
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document });
    await user.click(await view.findByRole("button", { name: /^GitHub/ }));
    const dialog = await view.findByRole("dialog");
    expect(
      within(dialog).getByRole("checkbox", {
        name: "Use Download workflow run logs",
      }),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Downloads an archive of log files for a workflow run.",
      ),
    ).toBeTruthy();
    expect(dialog.textContent ?? "").not.toMatch(STORED_NAME);
    expect(dialog.textContent ?? "").not.toMatch(/\bGITHUB\b/);

    await user.type(
      within(dialog).getByRole("searchbox", { name: "Search GitHub tools" }),
      "get the authenticated user",
    );
    await waitFor(() =>
      expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1),
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "Use Get the authenticated user",
      }),
    );
    expect(
      (
        within(dialog).getByRole("checkbox", {
          name: "Use Get the authenticated user",
        }) as HTMLElement
      ).getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("What would happen's Tool chip", () => {
  test("is a search over the app's tools in words, and choosing one names it in words", async () => {
    const vocabulary: WhatIfVocabulary = {
      bots: [],
      people: [],
      groups: [],
      apps: [
        {
          id: GITHUB,
          name: "GitHub",
          tools: (APPS[GITHUB] ?? []).map((action) => ({
            name: action.slug,
            effect: "read" as const,
            destructive: false,
          })),
        },
      ],
    };
    const chosen: WhatIfAction[] = [];
    function Chips() {
      const [action, setAction] = useState<WhatIfAction>({
        bot: "",
        person: "",
        group: "",
        initiator: "",
        surface: "app",
        app: GITHUB,
        tool: "",
        intent: "",
        host: "",
        label: "",
        command: "",
        file: "",
      } as unknown as WhatIfAction);
      return (
        <ActionChips
          action={action}
          onChange={(next) => {
            chosen.push(next);
            setAction(next);
          }}
          vocabulary={vocabulary}
        />
      );
    }
    const view = render(
      <QueryClientProvider client={client()}>
        <Chips />
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document });
    const chip = view.container.querySelector(
      '[data-what-if-chip="tool"] button',
    ) as HTMLElement;
    await user.click(chip);
    const search = await view.findByRole("combobox", { name: "Search tools" });
    const options = () => view.getAllByRole("option");
    expect(options().length).toBe(APPS[GITHUB]?.length);
    for (const option of options())
      expect(option.textContent ?? "").not.toMatch(STORED_NAME);

    // Word by word: each tool whose words hold all three.
    await user.type(search, "workflow run logs");
    await waitFor(() => expect(options()).toHaveLength(3));
    await user.click(
      view.getByRole("option", { name: "Download workflow run logs Reads" }),
    );
    expect(chosen.at(-1)?.tool).toBe("GITHUB_DOWNLOAD_WORKFLOW_RUN_LOGS");
    await waitFor(() =>
      expect(chip.textContent ?? "").toContain("Download workflow run logs"),
    );
  });
});
