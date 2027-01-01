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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewSkillPage } from "@/components/manage/new-skill-page";
import { SkillPage } from "@/components/manage/skill-page";
import { SkillsPage } from "@/components/manage/skills-page";
import { pluginKeys } from "@/lib/plugins/queries";
import { skillKeys } from "@/lib/skills/queries";
import { answerAppsApi } from "./apps-api";
import { botGrantPath } from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";
import {
  SKILLS_PATH,
  skillPath,
  skillsResponse,
  type TodaySkill,
} from "./skills-api";

/**
 * The deployment's Skills under Admin: a list whose rows open each skill's page, a page of its own
 * for writing one, and the skill's page with a switch per Bot and deleting behind a confirmation.
 *
 * Drawn under the real paths (`/admin/skills`, `/admin/skills/new`, `/admin/skills/$slug`) so every
 * link and every navigation is the one the app makes, against a fake `fetch` that records writes.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let writes: { method: string; path: string; body: unknown }[];
let skills: TodaySkill[];
/** How many skills the first page of the list holds; the rest come on the next. All on one by default. */
let firstPage: number;

function skill(overrides: Partial<TodaySkill> = {}): TodaySkill {
  return {
    slug: "triage",
    ownerUserId: null,
    title: "Triage the inbox",
    summary: "Sorts new mail by what needs an answer",
    instructions: "Read my unread mail and sort it.",
    grantedTo: ["bot-ada"],
    tools: [],
    ...overrides,
  };
}

beforeEach(() => {
  writes = [];
  skills = [skill()];
  firstPage = Number.POSITIVE_INFINITY;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const path = url.split("?")[0] ?? url;
      const method = init?.method ?? "GET";
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          headers: { "content-type": "application/json" },
        });
      if (method !== "GET") {
        writes.push({
          method,
          path: url,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return json({ ok: true });
      }
      const bots = answerBotsList(input, init, {
        visible: [
          { id: "bot-ada", name: "Ada" },
          { id: "bot-grace", name: "Grace" },
        ],
        hidden: [],
      });
      if (bots) return bots;
      const apps = answerAppsApi(input, init, {
        servers: [
          {
            id: "notion",
            title: "Notion",
            logo: null,
            tools: [
              {
                name: "search_pages",
                description: "Search pages by title. Returns ids.",
                ref: "notion/search_pages",
                effect: "read",
              },
              {
                name: "create_page",
                description: "Create a page.",
                ref: "notion/create_page",
                effect: "write",
              },
            ],
          },
        ],
        botsMayCallBack: true,
      });
      if (apps) return apps;
      if (path === SKILLS_PATH) {
        const cursor = new URL(url, "http://localhost").searchParams.get(
          "cursor",
        );
        if (cursor === "next") return skillsResponse(skills.slice(firstPage));
        return skills.length > firstPage
          ? skillsResponse(skills.slice(0, firstPage), "next")
          : skillsResponse(skills);
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

function renderAt(path: string) {
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/admin/skills",
    component: SkillsPage,
  });
  const create = createRoute({
    getParentRoute: () => root,
    path: "/admin/skills/new",
    component: NewSkillPage,
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/admin/skills/$slug",
    component: function One() {
      const { slug } = one.useParams();
      return <SkillPage place="admin" slug={slug} />;
    },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([list, create, one]),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

describe("the Skills list", () => {
  test("each row opens the skill's page and says how many Bots offer it", async () => {
    const { view } = renderAt("/admin/skills");
    const row = (await view.findByText("Triage the inbox")).closest("a");
    expect(row?.getAttribute("href")).toBe("/admin/skills/triage");
    expect(
      within(row as HTMLElement).getByText(
        "Sorts new mail by what needs an answer",
      ),
    ).toBeTruthy();
    // The command is the skill's key, not something to read, and the row has no icon.
    expect(row?.textContent).not.toContain("/triage");
    expect(row?.querySelector("svg.icon-file-text")).toBeNull();
    expect(within(row as HTMLElement).getByText("1 of 2 Bots")).toBeTruthy();
    // No chip per Bot and no Remove on the row: those are on the skill's page.
    expect(view.queryByRole("button", { name: "Ada" })).toBeNull();
    expect(view.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(view.container.textContent).not.toContain("every Bot");
  });

  test("New skill is a link to its own page", async () => {
    const { view } = renderAt("/admin/skills");
    await view.findByText("Triage the inbox");
    expect(view.getByText("New skill").closest("a")?.getAttribute("href")).toBe(
      "/admin/skills/new",
    );
  });
});

describe("writing a skill", () => {
  test("saves it for the deployment and opens its page to choose the Bots", async () => {
    const { view, router } = renderAt("/admin/skills/new");
    const user = userEvent.setup({ document });
    await user.type(await view.findByLabelText("Command"), "Standup");
    await user.type(view.getByLabelText("Title"), "Standup notes");
    await user.type(
      view.getByLabelText("Instructions"),
      "Summarise yesterday.",
    );
    skills = [...skills, skill({ slug: "standup" })];
    await user.click(view.getByRole("button", { name: "Save skill" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/skills/standup"),
    );
    expect(writes).toEqual([
      {
        method: "PUT",
        path: skillPath("standup"),
        body: expect.objectContaining({
          title: "Standup notes",
          instructions: "Summarise yesterday.",
          forEveryone: true,
        }),
      },
    ]);
  });
});

describe("typing a skill's command", () => {
  /*
   * Lower-cased as typed. Rewriting a controlled field's value put the caret at its end, so a capital
   * typed in the middle sent the next letter to the end; and an input method's open composition was
   * rewritten under it. Every field that rewrites text as it is typed has this shape.
   */
  test("a capital typed in the middle is lower-cased and the caret stays after it", async () => {
    const { view } = renderAt("/admin/skills/new");
    const user = userEvent.setup({ document });
    const command = (await view.findByLabelText("Command")) as HTMLInputElement;
    await user.type(command, "standup");
    await user.type(command, "X", {
      initialSelectionStart: 5,
      initialSelectionEnd: 5,
    });
    expect(command.value).toBe("standxup");
    expect(command.selectionStart).toBe(6);
    expect(command.selectionEnd).toBe(6);
  });

  test("an input method's composition is left as typed until it ends", async () => {
    const { view } = renderAt("/admin/skills/new");
    const command = (await view.findByLabelText("Command")) as HTMLInputElement;
    fireEvent.compositionStart(command);
    fireEvent.input(command, { target: { value: "Ka" }, isComposing: true });
    expect(command.value).toBe("Ka");
    fireEvent.compositionEnd(command);
    expect(command.value).toBe("ka");
  });
});

describe("choosing a skill's tools", () => {
  test("each app is one row, and its tools are ticked in a dialog", async () => {
    const { view } = renderAt("/admin/skills/new");
    const user = userEvent.setup({ document });
    const notion = (await view.findByText("Notion")).closest("button");
    expect(within(notion as HTMLElement).getByText("None")).toBeTruthy();
    // No button per tool on the page itself.
    expect(view.queryByRole("button", { name: "search_pages" })).toBeNull();

    await user.click(notion as HTMLElement);
    const dialog = await view.findByRole("dialog");
    // Named for people, described by the first sentence as every list of tools says it, writes marked.
    expect(within(dialog).getByText("Search pages")).toBeTruthy();
    expect(within(dialog).getByText("Searches pages by title.")).toBeTruthy();
    expect(within(dialog).getByText("changes things")).toBeTruthy();
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Use Search pages" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Done" }));

    const row = view.getByText("Notion").closest("button") as HTMLElement;
    expect(within(row).getByText("Search pages")).toBeTruthy();
    expect(within(row).getByText("1 of 2 tools")).toBeTruthy();

    await user.type(view.getByLabelText("Title"), "Find a page");
    await user.type(view.getByLabelText("Command"), "find");
    await user.type(view.getByLabelText("Instructions"), "Find it.");
    await user.click(view.getByRole("button", { name: "Save skill" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toMatchObject({ tools: ["notion/search_pages"] });
  });

  test("Select all ticks every tool of the app", async () => {
    const { view } = renderAt("/admin/skills/new");
    const user = userEvent.setup({ document });
    await user.click(
      (await view.findByText("Notion")).closest("button") as HTMLElement,
    );
    const dialog = await view.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Select all" }),
    );
    expect(
      within(dialog).getByRole("button", { name: "Clear all" }),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    const row = view.getByText("Notion").closest("button") as HTMLElement;
    expect(within(row).getByText("All 2 tools")).toBeTruthy();
  });
});

describe("a skill's page", () => {
  test("each Bot's switch offers or withdraws the skill at once", async () => {
    const { view } = renderAt("/admin/skills/triage");
    const grace = await view.findByRole("switch", {
      name: "Grace offers Triage the inbox",
    });
    fireEvent.click(grace);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: "PUT",
      path: botGrantPath("bot-grace", "skill:triage"),
      body: {},
    });
    fireEvent.click(
      view.getByRole("switch", { name: "Ada offers Triage the inbox" }),
    );
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.method).toBe("DELETE");
    expect(writes[1]?.path).toBe(botGrantPath("bot-ada", "skill:triage"));
  });

  test("deleting asks first, then goes back to the list", async () => {
    const { view, router } = renderAt("/admin/skills/triage");
    const user = userEvent.setup({ document });
    await user.click(await view.findByRole("button", { name: "Delete skill" }));
    expect(writes).toEqual([]);
    const dialog = await view.findByRole("dialog");
    expect(within(dialog).getByText("Delete Triage the inbox?")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/skills"),
    );
    expect(writes).toEqual([
      { method: "DELETE", path: skillPath("triage"), body: null },
    ]);
  });

  test("a skill that is not there says so", async () => {
    const { view } = renderAt("/admin/skills/gone");
    expect(await view.findByText("Skill not found")).toBeTruthy();
  });
});

test("every page of the skills list is shown", async () => {
  skills = [
    skill({ slug: "triage", title: "Triage the inbox" }),
    skill({ slug: "standup", title: "Standup notes" }),
  ];
  firstPage = 1;
  const { view } = renderAt("/admin/skills");
  expect(await view.findByText("Standup notes")).toBeTruthy();
  expect(view.getByText("Triage the inbox")).toBeTruthy();
});

test("the skills are read under the plugins root, so a Bot's grant refreshes them", () => {
  // Turning a skill on for a Bot is a plugins grant, and invalidates the plugins root.
  expect(skillKeys.all.slice(0, pluginKeys.all.length)).toEqual([
    ...pluginKeys.all,
  ]);
});
