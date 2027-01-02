import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type BotTemplate, botTemplate } from "@openbot/shared/bot-templates";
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
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ScreenLink } from "@/components/settings-tools/screen-link";
import { TooltipProvider } from "@/components/ui/tooltip";
import { botsPageSearch, linkedAgentAddress } from "@/lib/agents/form";
import {
  ISOLATED_EXPLAINED,
  ISOLATED_PUBLIC,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
} from "@/lib/agents/isolation";
import type { Skill } from "@/lib/api/generated/model";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ModelCatalogue } from "@/lib/models/queries";
import { queryClient as appQueryClient } from "@/query-client";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  MY_CAPABILITIES_PATH,
} from "./admin-settings-api";
import { APPS_PATH, answerAppsApi, type TodayServer } from "./apps-api";
import {
  botAppPath,
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import {
  BOTS_PATH,
  connectionTestResponse,
  type SentRequest,
  sentRequest,
  TEST_CONNECTION_PATH,
} from "./bots-api";
import { catalogueBody, catalogueView } from "./models-api";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";

/*
 * `import.meta.glob` is Vite's, and `bun test` has no Vite. Stubbed as the other create tests stub
 * it: a brand with a vendored mark resolves to something drawable, one without to null.
 */
await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: (id: string | null | undefined) =>
    id ? `data:image/svg+xml,${id}` : null,
}));

// After the stub: a static import is hoisted and would load the real marks module first.
const { NewBotSheet } = await import("@/components/agents/new-bot-sheet");

/**
 * The New Bot sheet, end to end against a stubbed server.
 *
 * What it promises: a name is the only thing asked for before Continue; where it runs is answered by
 * recognition, with the partners people look for first; a Bot that runs here is created straight
 * from that answer; one somebody else runs is created only once the server has reached its address;
 * and a Bot made with nothing but a name still satisfies a server that requires a title and a role
 * description.
 */

// An origin, as the app has: at about:blank a shipped mark's path can't resolve, and fails to load.
beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.test/" }));
// These tests cover the full list of models and efforts: All models (lib/models/picker-mode.ts).
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let edition: "team" | "personal" = "team";
let builtInAvailable = true;
/** Whether the deployment can make a computer for one Bot, and whether the person holds the switch. */
let isolationAvailable = true;
let mayIsolate = true;
/** What the server says when asked to reach an address, or the Response it answers instead. */
let verdict:
  | { ok: true; events: string[] }
  | { ok: false; reason: string }
  | (() => Response);
/** Every request to try an address, as sent. */
let tests: SentRequest[] = [];
/** Every create sent, with its body. */
let creates: Record<string, unknown>[] = [];
/** Every address the server was asked to reach. */
let dialled: string[] = [];
/** The person's own apps the server offers to give a new Bot, and every give it was sent. */
let giveable: {
  key: string;
  displayName: string;
  logo: null;
  account: string;
}[] = [];
/**
 * Every give sent, which is how an app the person left ticked reaches the new Bot, with the
 * Idempotency-Key of each try, and how many to answer 503 before one goes through.
 */
let given: string[] = [];
let giveKeys: string[] = [];
let giveFailures = 0;
/** Every take-back sent: none, since the Bot is made with none of the person's apps. */
let takenBack: string[] = [];
/** Every app that is turned on, as listApps lists them, and every path the sheet asked for. */
let servers: TodayServer[] = [];
let requested: string[] = [];
/** A create the server refuses with this sentence, as it refuses an address it couldn't reach. */
let createRefusal: string | undefined;
/** The models this person may pick, or none when the catalogue isn't served. */
let models: ModelCatalogue | undefined;
/** Whether this person may connect an AI provider themselves (OpenBot Cloud's own AI). */
let mayConnect = false;

/**
 * The skills the person can see (listSkills), every skill saved under its slug (replaceSkill) and
 * every grant put on a Bot (replaceBotGrant), as the API answers them.
 */
let skillsThere: Skill[] = [];
let skillsSaved: { slug: string; body: Record<string, unknown> }[] = [];
let grantsSent: string[] = [];
/** Slugs the server holds for skills this person can't see, so it refuses a write to them. */
let skillsHeldUnseen: string[] = [];

const SKILLS_PATH = "/api/v2/organizations/default/skills";

function answerSkillsApi(
  path: string,
  init: RequestInit | undefined,
  body: Record<string, unknown> | undefined,
): Response | undefined {
  if (path.split("?")[0] === SKILLS_PATH && (init?.method ?? "GET") === "GET")
    return Response.json({ skills: skillsThere, nextCursor: null });
  if (path.startsWith(`${SKILLS_PATH}/`) && init?.method === "PUT" && body) {
    const slug = decodeURIComponent(path.slice(SKILLS_PATH.length + 1));
    /*
     * A slug held by a skill this person can't see: somebody else's own, or one granted to a team
     * they aren't in. The server refuses the write as it refuses changing somebody else's skill.
     */
    if (skillsHeldUnseen.includes(slug))
      return Response.json(
        {
          type: "https://open.bot/errors/permission-denied",
          title: "Permission denied.",
          status: 403,
          detail: `${slug} belongs to somebody else. Only an admin can change it.`,
          code: "PERMISSION_DENIED",
          category: "permission",
          retryable: false,
        },
        {
          status: 403,
          headers: { "content-type": "application/problem+json" },
        },
      );
    skillsSaved.push({ slug, body });
    const skill: Skill = {
      slug,
      title: String(body.title),
      summary: String(body.summary ?? ""),
      instructions: String(body.instructions),
      tools: (body.tools as string[]) ?? [],
      ownerId: "usr_me",
      botIds: [],
      usableOnYourBots: true,
    };
    skillsThere.push(skill);
    return Response.json(skill);
  }
  const grant = /\/bots\/([^/]+)\/grants\/([^/?]+)$/.exec(path);
  if (grant && init?.method === "PUT") {
    const id = decodeURIComponent(grant[2] ?? "");
    grantsSent.push(`${decodeURIComponent(grant[1] ?? "")} ${id}`);
    const slug = id.replace(/^skill:/, "");
    return Response.json({
      id,
      kind: "skill",
      ref: slug,
      action: null,
      skill: { slug, title: slug, summary: "" },
    });
  }
  return undefined;
}

const CATALOGUE: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    { id: "gpt-5.5", label: "GPT-5.5", vendor: "openai" },
  ],
};

beforeEach(() => {
  createRefusal = undefined;
  models = undefined;
  mayConnect = false;
  appQueryClient.clear();
  builtInAvailable = true;
  isolationAvailable = true;
  mayIsolate = true;
  verdict = { ok: true, events: ["RUN_STARTED"] };
  tests = [];
  creates = [];
  dialled = [];
  giveable = [];
  given = [];
  giveKeys = [];
  giveFailures = 0;
  takenBack = [];
  servers = [];
  requested = [];
  skillsThere = [];
  skillsSaved = [];
  grantsSent = [];
  skillsHeldUnseen = [];
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requested.push(String(path));
      if (
        models &&
        catalogueView(new URL(String(path), "http://localhost/")) === "offered"
      )
        return Response.json(catalogueBody(models));
      if (mayConnect && String(path).endsWith("/people/me/ai-connection"))
        return Response.json({
          available: true,
          required: false,
          uses: "organization",
        });
      if (path === DEPLOYMENT_PATH) {
        return deploymentResponse({
          edition,
          builtInBots: builtInAvailable,
          isolatedBots: isolationAvailable,
        });
      }
      // The switches as they apply to this person, shaped as the API's `people/me/capabilities` answers.
      if (path === MY_CAPABILITIES_PATH) {
        return Response.json({
          capabilities: { isolatedComputers: mayIsolate },
          enforced: true,
        });
      }
      if (path === TEST_CONNECTION_PATH) {
        tests.push(sentRequest(path, init));
        dialled.push(body.endpoint);
        return typeof verdict === "function"
          ? verdict()
          : connectionTestResponse(verdict);
      }
      if (path === BOTS_PATH && init?.method === "POST") {
        if (createRefusal) {
          return Response.json(
            {
              type: "about:blank",
              title: "Bad Request",
              status: 400,
              code: "VALIDATION_ERROR",
              detail: createRefusal,
            },
            {
              status: 400,
              headers: { "content-type": "application/problem+json" },
            },
          );
        }
        creates.push(body);
        return Response.json({ bot: { id: "agent_new" } }, { status: 201 });
      }
      if (String(path).startsWith(GIVEABLE_APPS_PATH))
        return giveableAppsResponse(
          giveable.map((app) => ({
            ...app,
            account: app.account as "personal" | "shared" | "deployment",
          })),
        );
      const apps = answerAppsApi(path, init, { servers });
      if (apps) return apps;
      if (String(path).endsWith("/give") && init?.method === "POST") {
        given.push(String(path));
        giveKeys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
        if (giveFailures > 0) {
          giveFailures -= 1;
          return new Response(null, { status: 503 });
        }
        return Response.json({ given: [] });
      }
      if (String(path).endsWith("/take-back") && init?.method === "POST") {
        takenBack.push(String(path));
        return Response.json({ takenBack: [] });
      }
      const skills = answerSkillsApi(String(path), init, body);
      if (skills) return skills;
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

async function draw(screen: ReactNode, drawn: "team" | "personal" = "team") {
  edition = drawn;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // What this OpenBot offers, read before the sheet opens as the app has read it by then.
  await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => screen }),
  });
  // Inside the provider the app's root gives every tooltip.
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * The sheet open, on its first step: where the Bot will run. Given a template, opened as the
 * Templates tab's Use template opens it, filled in from that template.
 */
async function opened(
  onCreated: (id: string) => void = () => {},
  template?: BotTemplate,
) {
  const view = await draw(
    <NewBotSheet
      onClose={() => {}}
      onCreated={onCreated}
      open
      template={template}
    />,
  );
  await view.findByLabelText("Name");
  const user = userEvent.setup({ document: view.container.ownerDocument });
  return { view, user };
}

async function customFlow() {
  const result = await opened();
  await result.user.type(result.view.getByLabelText("Name"), "Expense Review");
  await result.user.click(
    result.view.getByRole("button", { name: /^Bring your own agent/ }),
  );
  return result;
}
async function connected(address = "https://agent.example.com/ag-ui") {
  const { view, user } = await customFlow();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  await user.click(view.getByRole("button", { name: /^LangChain/ }));
  if (address)
    await user.type(await view.findByLabelText("Agent address"), address);
  return { view, user };
}

/** Long enough for a request the press started to have reached `fetch`. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

test("opens on New Bot details and creates locally without another screen", async () => {
  const { view, user } = await opened();
  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect(view.queryByRole("button", { name: /^Run here/ })).toBeNull();
  expect(
    view
      .getByRole("button", { name: /^Bring your own agent/ })
      .hasAttribute("aria-pressed"),
  ).toBe(false);
  // The card names the frameworks it stands for, so the support is visible before it is opened.
  expect(
    view.getByRole("button", {
      name: /Claude Agent SDK, LangChain, Google ADK or \d+ other frameworks\.$/,
    }),
  ).toBeTruthy();
  // Never a dead button: with no name, Create says the name is needed and creates nothing.
  const create = view.getByRole("button", { name: "Create Bot" });
  expect(create.hasAttribute("disabled")).toBe(false);
  await user.click(create);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Name is required.",
  );
  expect(document.activeElement).toBe(view.getByLabelText("Name"));
  expect(creates).toHaveLength(0);
  await user.type(view.getByLabelText("Name"), "Expense Review");
  expect(view.queryByRole("alert")).toBeNull();
});

test("OpenBot's orb listens once the Bot has a name, and says done on the created view", async () => {
  const { view, user } = await opened();
  const orb = () =>
    document.querySelector<HTMLElement>("[data-orb=openbot]")?.dataset.state;
  expect(orb()).toBe("idle");
  const name = view.getByLabelText("Name");
  await user.type(name, "Expense Review");
  expect(orb()).toBe("listening");
  await act(async () => {
    fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
  });
  expect(await view.findByText("Expense Review is ready")).toBeTruthy();
  expect(orb()).toBe("done");
});

test("unavailable hosting still permits the custom path", async () => {
  builtInAvailable = false;
  const { view, user } = await opened();
  await settle();
  // Whether a Bot can run here is the deployment's to say.
  expect(requested).toContain(DEPLOYMENT_PATH);
  expect(requested.filter((path) => path.includes("/api/agents"))).toEqual([]);
  expect(view.queryByRole("button", { name: /^Run here/ })).toBeNull();
  expect(
    view.queryByRole("button", { name: /^Bring your own agent/ }),
  ).toBeNull();
  // Continue with no name says so and stays on the details.
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Name is required.",
  );
  expect(view.queryByRole("button", { name: /^LangChain/ })).toBeNull();
  await user.type(view.getByLabelText("Name"), "External");
  await user.click(view.getByRole("button", { name: "Continue" }));
  const framework = view.getByRole("button", { name: /^LangChain/ });
  expect(framework.hasAttribute("aria-pressed")).toBe(false);
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  await user.click(framework);
  expect(await view.findByLabelText("Agent address")).toBeTruthy();
  expect(view.getByText("LangChain")).toBeTruthy();
  await user.type(
    view.getByLabelText("Agent address"),
    "https://agent.example.test/ag-ui",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.roleDescription).toBe("Connected from LangChain.");
});

test("Create fills in what was left blank, then hands over", async () => {
  const handedOver: string[] = [];
  const { view, user } = await opened((id) => handedOver.push(id));
  const name = await view.findByLabelText("Name");
  await user.type(name, "Expense Review");
  // Enter in the name is Create.
  await act(async () => {
    fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
  });

  expect(await view.findByText("Expense Review is ready")).toBeTruthy();
  expect(creates).toHaveLength(1);
  // Its subtitle says what runs it: OpenBot itself.
  expect(creates[0]).toMatchObject({
    name: "Expense Review",
    title: "Powered by OpenBot",
    visibility: "private",
    endpoint: "",
  });
  /*
   * It runs inside OpenBot, on the engine new Bots run on: OpenBot's own LangGraph (TypeScript)
   * agent, named with no address. The server still picks each run's engine for the sign-in.
   */
  expect(creates[0]).toMatchObject({ harness: "langgraph-ts" });
  // For a Bot that runs here this is its system prompt, so it has to be something it can act on.
  expect(String(creates[0]?.roleDescription)).toStartWith(
    "You are Expense Review.",
  );

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1800));
  });
  expect(handedOver).toEqual(["agent_new"]);
});

/*
 * Instructions run to 5000 characters. Seen dogfooding: the field stopped taking text at 1000, so
 * instructions pasted in were cut off without a word.
 */
test("instructions up to 5000 characters are sent whole, and the field takes no more", async () => {
  const { view, user } = await opened();
  await user.type(view.getByLabelText("Name"), "Expense Review");
  const instructions = view.getByLabelText(
    /^Instructions/,
  ) as HTMLTextAreaElement;
  const most = `${"Check receipts. ".repeat(312)}Done.res`;
  expect(most).toHaveLength(5000);
  // One character past the most it takes: the field stops at 5000.
  await userEvent
    .setup({ document: view.container.ownerDocument, delay: null })
    .type(instructions, `${most}t`);
  expect(instructions.value).toBe(most);

  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.roleDescription).toBe(most);
  // Typing 5000 characters a key at a time takes seconds on a busy runner.
}, 60_000);

test("refuses an empty or unreachable custom endpoint without creating", async () => {
  verdict = { ok: false, reason: "Nothing answered at that address." };
  const { view, user } = await connected("");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Enter your agent's address.")).toBeTruthy();
  expect(dialled).toEqual([]);
  await user.type(
    view.getByLabelText("Agent address"),
    "https://agent.example.com/ag-ui",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(
    await view.findByText("Nothing answered at that address."),
  ).toBeTruthy();
  expect(creates).toEqual([]);
});

test("a test the server refused says the server's own sentence, and creates nothing", async () => {
  verdict = () =>
    Response.json(
      {
        type: "about:blank",
        title: "Forbidden",
        status: 403,
        detail: "You can't add Bots that run somewhere else.",
      },
      { status: 403, headers: { "content-type": "application/problem+json" } },
    );
  const { view, user } = await connected();
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(
    await view.findByText("You can't add Bots that run somewhere else."),
  ).toBeTruthy();
  expect(creates).toEqual([]);
});

test("a test that never reached the server says it could not be tested, and creates nothing", async () => {
  verdict = () => {
    throw new TypeError("Failed to fetch");
  };
  const { view, user } = await connected();
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(
    await view.findByText("The connection could not be tested."),
  ).toBeTruthy();
  expect(creates).toEqual([]);
});

test("checks the connection then creates with its saved name and key", async () => {
  const { view, user } = await connected();
  await user.type(view.getByLabelText(/Key/), "Bearer secret");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Expense Review is ready");
  expect(dialled).toEqual(["https://agent.example.com/ag-ui"]);
  // The address is tried at the API's address, with the unsaved key, as a write of its own.
  expect(tests).toEqual([
    {
      method: "POST",
      path: TEST_CONNECTION_PATH,
      key: expect.stringMatching(/^[0-9a-f]{32}$/),
      body: {
        endpoint: "https://agent.example.com/ag-ui",
        headers: { Authorization: "Bearer secret" },
      },
    },
  ]);
  expect(creates[0]).toMatchObject({
    name: "Expense Review",
    endpoint: "https://agent.example.com/ag-ui",
    auth: { header: "Authorization", value: "Bearer secret" },
    // The framework picked from the list, by the name the list showed.
    title: "Powered by LangChain",
    // And by its id, so the Bot is told what runs it whatever its subtitle becomes.
    harness: "langgraph",
  });
});

test("preserves every entry across back navigation and hosting switches", async () => {
  const { view, user } = await connected();
  await user.type(view.getByLabelText(/Key/), "Bearer secret");
  await user.click(view.getByRole("button", { name: "Back" }));
  expect(
    view
      .getByRole("button", { name: /^LangChain/ })
      .getAttribute("aria-pressed"),
  ).toBeNull();
  await user.click(view.getByRole("button", { name: "Back" }));
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Expense Review",
  );
  await user.type(view.getByLabelText(/^Instructions/), "Review carefully");
  await user.click(view.getByRole("button", { name: /Public/ }));
  expect(
    (view.getByLabelText(/^Instructions/) as HTMLTextAreaElement).value,
  ).toBe("Review carefully");
  await user.click(view.getByRole("button", { name: /^Bring your own agent/ }));
  await user.click(view.getByRole("button", { name: /^LangChain/ }));
  expect((view.getByLabelText("Agent address") as HTMLInputElement).value).toBe(
    "https://agent.example.com/ag-ui",
  );
  expect((view.getByLabelText(/Key/) as HTMLInputElement).value).toBe(
    "Bearer secret",
  );
  await user.click(view.getByRole("button", { name: "Back" }));
  await user.click(view.getByRole("button", { name: "Back" }));
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Expense Review is ready");
  expect(creates[0]).toMatchObject({
    endpoint: "",
    visibility: "public",
    roleDescription: "Review carefully",
  });
  expect(creates[0]).not.toHaveProperty("auth");
});

test("the person's own apps arrive ticked, and the ones left ticked are given once the Bot exists", async () => {
  giveable = [
    {
      key: "composio-gmail",
      displayName: "Gmail",
      logo: null,
      account: "personal",
    },
    {
      key: "routines",
      displayName: "Routines",
      logo: null,
      account: "deployment",
    },
  ];
  const { view, user } = await opened();
  await user.type(await view.findByLabelText("Name"), "Research");
  const gmail = await view.findByRole("checkbox", { name: "Gmail" });
  const routines = view.getByRole("checkbox", { name: "Routines" });
  expect(gmail.getAttribute("aria-checked")).toBe("true");
  expect(routines.getAttribute("aria-checked")).toBe("true");
  await user.click(routines);
  expect(routines.getAttribute("aria-checked")).toBe("false");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Research is ready")).toBeTruthy();
  await waitFor(() =>
    expect(given).toEqual([
      `${botAppPath("agent_new", "composio-gmail")}/give`,
    ]),
  );
  // The one unticked is a no the server keeps: the Bot is made with none of the person's apps.
  expect(creates[0]?.connectedApps).toBe("none");
  expect(takenBack).toEqual([]);
});

/*
 * A PLUG BESIDE GMAIL. The server keeps no logo for the app, and the row handed PluginLogo the logo
 * alone, so the mark the app ships for Gmail was never found. Each row finds it by the app's key,
 * in the one box New Bot's marks sit in (`ConnectorTile`).
 */
test("an app the server has no logo for shows the mark the app ships for it", async () => {
  giveable = [
    {
      key: "composio-gmail",
      displayName: "Gmail",
      logo: null,
      account: "personal",
    },
  ];
  const { view, user } = await opened();
  await user.type(await view.findByLabelText("Name"), "Research");
  const gmail = await view.findByRole("checkbox", { name: "Gmail" });
  const row = gmail.closest("label");
  expect(
    row?.querySelector("[data-connector-tile] img")?.getAttribute("src"),
  ).toEndWith("/brands/gmail.svg");
});

/*
 * FOUND IN DOGFOODING (13 Dec 2026). A private Bot made with every app unticked opened with every
 * one of them on. Where an organization's apps are open, the server gives a person's own Bot each
 * app they connected unless the person decided that app on that Bot, and an untick sent nothing, so
 * there was nothing to keep. The Bot is now made with none of them (`connectedApps: "none"`), which
 * the server keeps as the person's no on each, in the same write.
 */
test("every app unticked: the Bot is made with none of them, and nothing is given", async () => {
  giveable = [
    {
      key: "composio-slack",
      displayName: "Slack",
      logo: null,
      account: "personal",
    },
    {
      key: "composio-github",
      displayName: "GitHub",
      logo: null,
      account: "personal",
    },
    {
      key: "notion",
      displayName: "Notion",
      logo: null,
      account: "shared",
    },
  ];
  const created: string[] = [];
  const { view, user } = await opened((id) => created.push(id));
  await user.type(await view.findByLabelText("Name"), "No apps");
  for (const name of ["Slack", "GitHub", "Notion"]) {
    const box = await view.findByRole("checkbox", { name });
    await user.click(box);
    expect(box.getAttribute("aria-checked")).toBe("false");
  }
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("No apps is ready")).toBeTruthy();
  expect(creates[0]?.connectedApps).toBe("none");
  await waitFor(() => expect(created).toEqual(["agent_new"]), {
    timeout: 4000,
  });
  expect(given).toEqual([]);
  expect(takenBack).toEqual([]);
});

test("an app given that fails for a moment is sent again with the same key, until it goes through", async () => {
  giveable = [
    {
      key: "composio-slack",
      displayName: "Slack",
      logo: null,
      account: "personal",
    },
  ];
  giveFailures = 1;
  const created: string[] = [];
  const { view, user } = await opened((id) => created.push(id));
  await user.type(await view.findByLabelText("Name"), "With Slack");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("With Slack is ready")).toBeTruthy();
  await waitFor(() => expect(given).toHaveLength(2), { timeout: 4000 });
  expect(new Set(giveKeys).size).toBe(1);
  // The hand-over waits for it, so the Bot's page opens with its apps as the person left them.
  await waitFor(() => expect(created).toEqual(["agent_new"]), {
    timeout: 4000,
  });
});

test("a person with no apps to give is asked nothing about apps", async () => {
  const { view } = await opened();
  await view.findByLabelText("Name");
  await settle();
  expect(view.queryByText("Connectors it can use")).toBeNull();
});

/** On the details step the sheet opens on, with a name typed. */
async function named(name = "Research") {
  const { view, user } = await opened();
  await user.type(await view.findByLabelText("Name"), name);
  await settle();
  return { view, user };
}

/** The text of the tooltip beside Isolated, opened the way a pointer opens it. */
async function isolatedTooltip(
  view: Awaited<ReturnType<typeof named>>["view"],
  user: Awaited<ReturnType<typeof named>>["user"],
) {
  await user.hover(view.getByRole("button", { name: "What Isolated means" }));
  return (await view.findByText(new RegExp(ISOLATED_EXPLAINED.slice(0, 30))))
    .textContent;
}

test("Isolated is offered with what it means, and a public Bot is told who shares it", async () => {
  const { view, user } = await named();
  const isolated = await view.findByRole("checkbox", { name: "Isolated" });
  expect(isolated.getAttribute("aria-checked")).toBe("false");
  expect(isolated.hasAttribute("data-disabled")).toBe(false);
  expect(await isolatedTooltip(view, user)).toBe(ISOLATED_EXPLAINED);

  await user.unhover(view.getByRole("button", { name: "What Isolated means" }));
  await user.click(view.getByRole("button", { name: /Public/ }));
  expect(await isolatedTooltip(view, user)).toBe(
    `${ISOLATED_EXPLAINED} ${ISOLATED_PUBLIC}`,
  );
});

test("a ticked Isolated is sent with the Bot, and an unticked one says no", async () => {
  const { view, user } = await named("Research");
  await user.click(await view.findByRole("checkbox", { name: "Isolated" }));
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Research is ready")).toBeTruthy();
  expect(creates[0]).toMatchObject({ name: "Research", isolated: true });

  cleanup();
  creates = [];
  const again = await named("Plain");
  await again.user.click(
    again.view.getByRole("button", { name: "Create Bot" }),
  );
  expect(await again.view.findByText("Plain is ready")).toBeTruthy();
  expect(creates[0]).toMatchObject({ name: "Plain", isolated: false });
});

test("a deployment that cannot make a second computer shows Isolated disabled, and says why", async () => {
  isolationAvailable = false;
  const { view, user } = await named();
  const isolated = await view.findByRole("checkbox", { name: "Isolated" });
  expect(isolated.hasAttribute("data-disabled")).toBe(true);
  expect(view.getByText(ISOLATION_UNAVAILABLE)).toBeTruthy();
  await user.click(isolated);
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Research is ready");
  expect(creates[0]).toMatchObject({ isolated: false });
});

test("somebody an admin has not allowed sees Isolated disabled, and why", async () => {
  mayIsolate = false;
  const { view } = await named();
  const isolated = await view.findByRole("checkbox", { name: "Isolated" });
  expect(isolated.hasAttribute("data-disabled")).toBe(true);
  expect(await view.findByText(ISOLATION_NOT_ALLOWED)).toBeTruthy();
});

test("custom-agent selection validates the name before advancing", async () => {
  const { view, user } = await opened();
  await user.type(view.getByLabelText("Name"), "   ");
  await user.click(view.getByRole("button", { name: /^Bring your own agent/ }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Name is required.",
  );
  expect(document.activeElement).toBe(view.getByLabelText("Name"));
  expect(view.queryByRole("button", { name: /^LangChain/ })).toBeNull();
  await user.type(view.getByLabelText("Name"), "My Bot");
  await user.click(view.getByRole("button", { name: /^Bring your own agent/ }));
  expect(await view.findByRole("button", { name: /^LangChain/ })).toBeTruthy();
});

test("personal Bot creation hides team visibility and isolation controls and links to Business", async () => {
  const view = await draw(
    <NewBotSheet open onClose={() => {}} onCreated={() => {}} />,
    "personal",
  );
  await view.findByLabelText("Name");
  expect(view.queryByText("Who can see it")).toBeNull();
  expect(view.queryByRole("checkbox", { name: "Isolated" })).toBeNull();
  // It opens the OpenBot for Business dialog over the sheet, never the website.
  expect(
    view.queryByRole("link", {
      name: "Give each Bot its own computer with OpenBot for Business.",
    }),
  ).toBeNull();
  expect(
    view.getByRole("button", {
      name: "Give each Bot its own computer with OpenBot for Business.",
    }),
  ).toBeTruthy();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  const name = view.getByLabelText("Name");
  await user.type(name, "Personal Research");
  await act(async () => {
    fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
  });
  await view.findByText("Personal Research is ready");
  expect(creates).toHaveLength(1);
  expect(creates[0]).toMatchObject({ visibility: "private", isolated: false });
});

/**
 * What the Windows personal install showed: Gmail turned on but not connected, Parallel Search on
 * from the start, and Routines. Only Routines is the person's to give, so the sheet listed only
 * Routines, and the Bot it made came out with all three.
 */
const TURNED_ON: TodayServer[] = [
  { id: "composio-gmail", title: "Gmail", logo: null },
  { id: "parallel-search", title: "Parallel Search", logo: null },
  { id: "routines", title: "Routines", logo: null },
];
const ROUTINES_ONLY = [
  {
    key: "routines",
    displayName: "Routines",
    logo: null,
    account: "deployment",
  },
];

test("personal: the sheet lists every app that is turned on, with nothing to untick", async () => {
  servers = TURNED_ON;
  giveable = ROUTINES_ONLY;
  const view = await draw(
    <NewBotSheet open onClose={() => {}} onCreated={() => {}} />,
    "personal",
  );
  const list = await view.findByRole("list", { name: "Connectors it can use" });
  // What a reader hears: an app with no mark shows its initial, hidden from screen readers.
  const read = (item: Element) => {
    const copy = item.cloneNode(true) as Element;
    for (const hidden of copy.querySelectorAll("[aria-hidden=true]"))
      hidden.remove();
    return copy.textContent;
  };
  expect(Array.from(list.querySelectorAll("li")).map(read)).toEqual([
    "Gmail",
    "Parallel Search",
    // Routines says what asking for one sounds like, and where they all are.
    "Routinese.g. “every weekday at 9, send me…”Open Routines",
  ]);
  // Where to manage them: the Connectors page itself, linked, never where it sits.
  expect(
    view.getByRole("link", { name: "Connectors page" }).getAttribute("href"),
  ).toBe("/connections");
  expect(
    within(list)
      .getByRole("link", { name: "Open Routines" })
      .getAttribute("href"),
  ).toBe("/routines");
  expect(view.queryAllByRole("checkbox")).toHaveLength(0);
});

test("team: the sheet offers only the apps the person can give, ticked", async () => {
  servers = TURNED_ON;
  giveable = ROUTINES_ONLY;
  const { view } = await opened();
  const routines = await view.findByRole("checkbox", { name: "Routines" });
  expect(routines.getAttribute("aria-checked")).toBe("true");
  expect(view.queryByText("Gmail")).toBeNull();
  expect(view.queryByText("Parallel Search")).toBeNull();
  expect(
    view.getByText("It always uses the account of whoever is asking."),
  ).toBeTruthy();
  expect(requested.filter((path) => path.startsWith(APPS_PATH))).toEqual([]);
});

/**
 * Mastra is offered beside the others, with its mark, and picking it connects a Mastra server.
 *
 * A Mastra server has no AG-UI route, so the AG-UI test can only fail against one. The create carries
 * the framework instead, and the server proves the address against Mastra's own API before it saves
 * anything. What it refused with is shown under the address, as a failed test is.
 */
test("Mastra is offered with its mark, and picking it connects a Mastra server", async () => {
  const { view, user } = await customFlow();
  const mastra = view.getByRole("button", { name: /^Mastra/ });
  const mark = mastra.querySelector("img[data-mark='Mastra']");
  expect(mark?.getAttribute("src")).toBe("data:image/svg+xml,mastra");

  await user.click(mastra);
  // The framework named at the top of the address step; the trust hint's link says Mastra too.
  expect(view.getByText("Mastra", { selector: "span" })).toBeTruthy();
  await user.type(
    await view.findByLabelText("Agent address"),
    "https://mastra.example.com",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Expense Review is ready");
  expect(tests).toEqual([]);
  expect(creates[0]).toMatchObject({
    endpoint: "https://mastra.example.com",
    title: "Powered by Mastra",
    harness: "mastra",
  });
});

test("an address the server could not reach as a Mastra server says why, under the address", async () => {
  const refusal =
    "Couldn't reach a Mastra server at that address. It runs no agents.";
  const { view, user } = await customFlow();
  await user.click(view.getByRole("button", { name: /^Mastra/ }));
  await user.type(
    await view.findByLabelText("Agent address"),
    "https://mastra.example.com",
  );
  createRefusal = refusal;
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText(refusal)).toBeTruthy();
  expect(view.getAllByText(refusal)).toHaveLength(1);
  expect(view.queryByText("Expense Review is ready")).toBeNull();
});

test("the LangGraph harness is offered as LangChain, the name people know it by", async () => {
  const { view } = await customFlow();
  const framework = view.getByRole("button", { name: /^LangChain/ });
  // LangChain's own name and a description that doesn't talk about graphs.
  expect(framework.textContent).not.toMatch(/Graph/);
});

/**
 * The trust hint under the address.
 *
 * The LangGraph and Mastra receivers that take a Bot's role and tool guidance as AG-UI context give
 * them full weight only to a caller they trust: one with a key, or one on a listener only it can
 * reach, with trusted ingress turned on. Somebody connecting one of those, or an agent OpenBot
 * can't name, is told so where they give the address, with that framework's setup linked. A
 * framework whose adapter passes the role through as it ships is told nothing about it.
 */
const FRAMEWORKS_DOCS =
  "https://github.com/CopilotKit/OpenBot/blob/main/docs/agent-frameworks.md";
const TRUST_HINT = /your agent has to trust OpenBot/;

/** The address step, reached by picking this framework. */
async function addressStep(framework: RegExp) {
  const { view, user } = await customFlow();
  await user.click(view.getByRole("button", { name: framework }));
  await view.findByLabelText("Agent address");
  return view;
}

/** The links in the hint, by their words. */
function setupLinks(hint: HTMLElement): Record<string, string | null> {
  return Object.fromEntries(
    [...hint.querySelectorAll("a")].map((link) => [
      link.textContent,
      link.getAttribute("href"),
    ]),
  );
}

test.each([
  [/^LangChain/, { LangGraph: `${FRAMEWORKS_DOCS}#langgraph` }],
  [/^Mastra/, { Mastra: `${FRAMEWORKS_DOCS}#mastra` }],
  [
    /^An agent you already run/,
    {
      LangGraph: `${FRAMEWORKS_DOCS}#langgraph`,
      Mastra: `${FRAMEWORKS_DOCS}#mastra`,
    },
  ],
])(
  "%p is told how to give the Bot its full role and tool guidance",
  async (framework, links) => {
    const view = await addressStep(framework);
    const hint = view.getByText(TRUST_HINT);
    expect(hint.textContent).toBe(
      `For the Bot to get its full role and tool guidance, your agent has to trust OpenBot. Add your agent's key below, or give the address of a listener only OpenBot can reach, with trusted ingress turned on. Set it up for ${Object.keys(links).join(" or ")}.`,
    );
    expect(setupLinks(hint)).toEqual(links);
    for (const link of hint.querySelectorAll("a")) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  },
);

test("a framework that passes the role through as it ships is told nothing about trust", async () => {
  const view = await addressStep(/^CrewAI/);
  expect(view.queryByText(TRUST_HINT)).toBeNull();
});

test("the hint stays under an address the server couldn't reach", async () => {
  verdict = { ok: false, reason: "Nothing answered at that address." };
  const { view, user } = await connected();
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(
    await view.findByText("Nothing answered at that address."),
  ).toBeTruthy();
  expect(view.getByText(TRUST_HINT)).toBeTruthy();
});

/**
 * Every setup the hint links is a section of docs/agent-frameworks.md, by the anchor GitHub gives
 * its heading, so a renamed heading can't leave the hint pointing at the top of the page.
 */
test("every setup the hint links is a section of the frameworks guide", async () => {
  const guide = await Bun.file(
    `${import.meta.dir}/../../docs/agent-frameworks.md`,
  ).text();
  const anchors = new Set(
    [...guide.matchAll(/^#{2,3} (.+)$/gm)].map(([, heading]) =>
      (heading ?? "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N} -]/gu, "")
        .replace(/ /g, "-"),
    ),
  );
  const view = await addressStep(/^An agent you already run/);
  const linked = Object.values(setupLinks(view.getByText(TRUST_HINT)));
  expect(linked).toHaveLength(2);
  for (const href of linked) {
    const [page, anchor] = (href ?? "").split("#");
    expect(page).toBe(FRAMEWORKS_DOCS);
    expect(anchors.has(anchor ?? "")).toBe(true);
  }
});

/** The Default model field's picker, by its label. */
async function defaultModelPicker(view: ReturnType<typeof render>) {
  const field = (await view.findByText("Default model")).closest(
    '[data-slot="field"]',
  ) as HTMLElement;
  return within(field).getByRole("combobox");
}

/** The picker's popup: the second dialog, over the sheet's own. */
async function pickerPopup(view: ReturnType<typeof render>) {
  await waitFor(() => expect(view.getAllByRole("dialog")).toHaveLength(2));
  return view.getAllByRole("dialog")[1] as HTMLElement;
}

/** Back to the sheet alone, once the picker's popup has closed. */
async function pickerClosed(view: ReturnType<typeof render>) {
  await waitFor(() => expect(view.getAllByRole("dialog")).toHaveLength(1));
}

test("a default model picked on New Bot is sent with the create", async () => {
  models = CATALOGUE;
  const { view, user } = await opened();
  await user.type(view.getByLabelText("Name"), "Designer");
  await user.click(await defaultModelPicker(view));
  const popup = await pickerPopup(view);
  await user.click(
    within(popup).getByRole("option", { name: "GPT-6.1 Terra" }),
  );
  await user.click(
    within(await pickerPopup(view)).getByRole("option", {
      name: "High",
    }),
  );
  await pickerClosed(view);
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.defaultModel).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
});

test("left alone, the Default model field sends nothing", async () => {
  models = CATALOGUE;
  const { view, user } = await opened();
  await defaultModelPicker(view);
  await user.type(view.getByLabelText("Name"), "Designer");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(Object.hasOwn(creates[0] ?? {}, "defaultModel")).toBe(false);
});

test("nothing to choose, no Default model field", async () => {
  models = { ...CATALOGUE, choosable: false };
  const { view } = await opened();
  await waitFor(() =>
    expect(requested.some((path) => path.includes("/model-catalogue"))).toBe(
      true,
    ),
  );
  await settle();
  expect(view.queryByText("Default model")).toBeNull();
});

test("connecting your own agent never sends a default model", async () => {
  models = CATALOGUE;
  const { view, user } = await opened();
  await user.click(await defaultModelPicker(view));
  await user.click(
    within(await pickerPopup(view)).getByRole("option", {
      name: /^GPT-5\.5/,
    }),
  );
  await pickerClosed(view);
  await user.type(view.getByLabelText("Name"), "Expense Review");
  await user.click(view.getByRole("button", { name: /^Bring your own agent/ }));
  await user.click(view.getByRole("button", { name: /^LangChain/ }));
  await user.type(
    await view.findByLabelText("Agent address"),
    "https://agent.example.com/ag-ui",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(Object.hasOwn(creates[0] ?? {}, "defaultModel")).toBe(false);
});

test("the Default model field offers no Connect more providers, so the half-made Bot is never left behind", async () => {
  models = CATALOGUE;
  mayConnect = true;
  const { view, user } = await opened();
  await user.type(view.getByLabelText("Name"), "Designer");
  await user.click(await defaultModelPicker(view));
  const popup = await pickerPopup(view);
  await settle();
  expect(
    within(popup).queryByRole("link", { name: "Connect more providers" }),
  ).toBeNull();
  // Nor does it ask who may connect one.
  expect(
    requested.some((path) => path.endsWith("/people/me/ai-connection")),
  ).toBe(false);
});

/*
 * Templates. New Bot starts blank, with Browse templates as its one way to the library. Use template
 * opens it filled in from the template, and Create makes an ordinary Bot through the ordinary writes:
 * createBot with the template's name and instructions as its role, the template's skill saved as the
 * person's own and granted to the Bot, and the person's own data app given to it.
 */
const BI = (() => {
  const template = botTemplate("business-intelligence");
  if (!template) throw new Error("No Business Intelligence template.");
  return template;
})();

test("New Bot opens blank, with no templates in it and one link to the library", async () => {
  const { view } = await opened();
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("");
  expect(
    (view.getByLabelText(/^Instructions/) as HTMLTextAreaElement).value,
  ).toBe("");
  expect(view.queryByText("Start from a template")).toBeNull();
  expect(view.queryByRole("button", { name: /^Business Intelligence/ })).toBe(
    null,
  );
  expect(view.queryByTestId("new-bot-template")).toBeNull();
  // A link drawn as a button, as every Button that leads to a page is (`Button`'s `nativeButton`).
  const browse = view.getByRole("button", { name: "Browse templates" });
  expect(browse.tagName).toBe("A");
  expect(browse.getAttribute("href")).toBe("/bots/templates");
});

test("a Bot started from the Business Intelligence template is made with its name, instructions and skill, and the person's data app", async () => {
  giveable = [
    {
      key: "sales-data",
      displayName: "Sales data",
      logo: null,
      account: "personal",
    },
  ];
  const handedOver: string[] = [];
  const { view, user } = await opened((id) => handedOver.push(id), BI);

  // The form is filled in, and stays the person's to change.
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Business Intelligence",
  );
  expect(
    (view.getByLabelText(/^Instructions/) as HTMLTextAreaElement).value,
  ).toBe(BI.instructions);
  // Which template, what it still needs from the person, and the skill it brings.
  expect(
    view.getByText("From the Business Intelligence template"),
  ).toBeTruthy();
  expect(view.getByTestId("new-bot-template").textContent).toContain(
    "Give it the connector that holds your data. It comes with the skill /explain-figure.",
  );
  // Their data app is on the form, ticked, as for any new Bot.
  expect(
    (await view.findByRole("checkbox", { name: "Sales data" })).getAttribute(
      "aria-checked",
    ),
  ).toBe("true");

  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Business Intelligence is ready")).toBeTruthy();
  expect(creates).toHaveLength(1);
  expect(creates[0]).toMatchObject({
    name: "Business Intelligence",
    title: "Powered by OpenBot",
    roleDescription: BI.instructions,
    visibility: "private",
    endpoint: "",
    harness: "langgraph-ts",
  });
  // Nothing about the template itself is sent: the server makes an ordinary Bot.
  expect(Object.keys(creates[0] ?? {}).sort()).toEqual(
    [
      "connectedApps",
      "endpoint",
      "harness",
      "isolated",
      "name",
      "roleDescription",
      "title",
      "visibility",
    ].sort(),
  );

  await waitFor(() =>
    expect(grantsSent).toEqual(["agent_new skill:explain-figure"]),
  );
  expect(skillsSaved).toEqual([
    {
      slug: "explain-figure",
      body: {
        title: "Explain a figure",
        summary: BI.skills[0]?.summary,
        instructions: BI.skills[0]?.instructions,
        tools: [],
        forEveryone: false,
      },
    },
  ]);
  expect(given).toEqual([`${botAppPath("agent_new", "sales-data")}/give`]);

  // The hand-over waits for the skill and the app, so the Bot's page opens with them on it.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1800));
  });
  expect(handedOver).toEqual(["agent_new"]);
});

test("Remove takes back only what the template wrote, and the Bot is made with no skill", async () => {
  const { view, user } = await opened(undefined, BI);
  const name = view.getByLabelText("Name") as HTMLInputElement;
  const instructions = view.getByLabelText(
    /^Instructions/,
  ) as HTMLTextAreaElement;
  // The person makes the name their own; the instructions stay the template's.
  await user.clear(name);
  await user.type(name, "Sales answers");
  expect(instructions.value).toBe(BI.instructions);

  await user.click(
    view.getByRole("button", {
      name: "Remove the Business Intelligence template",
    }),
  );
  expect(name.value).toBe("Sales answers");
  expect(instructions.value).toBe("");
  expect(view.queryByTestId("new-bot-template")).toBeNull();
  expect(view.queryByText(/It comes with the skill/)).toBeNull();

  // Removed, Create makes a Bot with no skill.
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  await settle();
  expect(skillsSaved).toEqual([]);
  expect(grantsSent).toEqual([]);
});

/*
 * A TEMPLATE'S SKILLS ALWAYS REACH THE BOT, under the slugs New Bot names. A slug is one skill in an
 * organization, and the example package and the person's own skills take common ones. A Deep Research
 * Bot made where the example package's /whats-changed was already there came with /check-sources
 * alone, while New Bot said it came with both. The other skill is never rewritten and never put on in
 * the template's place: the template's is saved under the next free slug, and said.
 */
const DEEP_RESEARCH = (() => {
  const template = botTemplate("deep-research");
  if (!template) throw new Error("No Deep Research template.");
  return template;
})();

/** The example package's /whats-changed: the organization's, granted to no team. */
const EXAMPLE_WHATS_CHANGED: Skill = {
  slug: "whats-changed",
  title: "What changed recently",
  summary: "List recently changed documents and say who changed them and when.",
  instructions:
    "List what has changed recently in the sources you can reach, newest first.",
  tools: ["google-drive/list_recent_files"],
  ownerId: null,
  botIds: [],
  usableOnYourBots: false,
};

test.each([
  ["the organization's, which the person may not put on a Bot", false],
  ["the person's own, which they may", true],
] as const)(
  "a template skill whose slug is taken by another skill, %s, goes on under the next free slug, and New Bot says so",
  async (_, usable) => {
    const theirs = {
      ...EXAMPLE_WHATS_CHANGED,
      ownerId: usable ? "usr_me" : null,
      usableOnYourBots: usable,
    };
    skillsThere = [theirs];
    const { view, user } = await opened(undefined, DEEP_RESEARCH);
    const note = view.getByTestId("new-bot-template");
    await waitFor(() =>
      expect(note.textContent).toContain(
        "It comes with the skills /whats-changed-2, /check-sources. /whats-changed is taken, so this Bot's is /whats-changed-2.",
      ),
    );

    await user.click(view.getByRole("button", { name: "Create Bot" }));
    await waitFor(() =>
      expect(grantsSent).toEqual([
        "agent_new skill:whats-changed-2",
        "agent_new skill:check-sources",
      ]),
    );
    // Both are the template's own, saved as the person's; theirs is left exactly as it was.
    const whatsChanged = DEEP_RESEARCH.skills[0];
    expect(skillsSaved.map((saved) => saved.slug)).toEqual([
      "whats-changed-2",
      "check-sources",
    ]);
    expect(skillsSaved[0]?.body).toMatchObject({
      title: whatsChanged?.title,
      instructions: whatsChanged?.instructions,
    });
    expect(skillsThere[0]).toEqual(theirs);
    // Said again once it is made, with the slug it went under.
    expect(
      (await view.findByTestId("new-bot-created-skills")).textContent,
    ).toBe(
      "It has /whats-changed-2 and /check-sources. /whats-changed is taken, so this Bot's is /whats-changed-2.",
    );
  },
);

test("a skill already there that is the template's own is put on as it is, not saved again", async () => {
  const whatsChanged = DEEP_RESEARCH.skills[0];
  if (!whatsChanged) throw new Error("No /whats-changed in Deep Research.");
  // From a Deep Research Bot made before: the same instructions, the person's own.
  skillsThere = [
    {
      slug: "whats-changed",
      title: whatsChanged.title,
      summary: whatsChanged.summary,
      instructions: whatsChanged.instructions,
      tools: [],
      ownerId: "usr_me",
      botIds: ["agent_before"],
      usableOnYourBots: true,
    },
  ];
  const { view, user } = await opened(undefined, DEEP_RESEARCH);
  await settle();
  const note = view.getByTestId("new-bot-template").textContent;
  expect(note).toContain(
    "It comes with the skills /whats-changed, /check-sources.",
  );
  expect(note).not.toContain("taken");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() =>
    expect(grantsSent).toEqual([
      "agent_new skill:whats-changed",
      "agent_new skill:check-sources",
    ]),
  );
  expect(skillsSaved.map((saved) => saved.slug)).toEqual(["check-sources"]);
  // Nothing moved, so nothing more to say than the note did.
  await settle();
  expect(view.queryByTestId("new-bot-created-skills")).toBeNull();
});

test("a slug held by a skill the person can't see moves the template's to the next free one", async () => {
  skillsHeldUnseen = ["explain-figure"];
  const { view, user } = await opened(undefined, BI);
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() =>
    expect(grantsSent).toEqual(["agent_new skill:explain-figure-2"]),
  );
  expect(skillsSaved.map((saved) => saved.slug)).toEqual(["explain-figure-2"]);
  expect((await view.findByTestId("new-bot-created-skills")).textContent).toBe(
    "It has /explain-figure-2. /explain-figure is taken, so this Bot's is /explain-figure-2.",
  );
});

/*
 * Templates work for any Bot. One somebody runs themselves gets the template's instructions as its
 * role, which OpenBot sends on every run (docs/agent-frameworks.md), exactly as a built-in Bot does.
 */
test("a Bot somebody runs themselves, started from the template, is made with the template's instructions as its role", async () => {
  const { view, user } = await opened(undefined, BI);
  await user.click(view.getByRole("button", { name: /^Bring your own agent/ }));
  await user.click(view.getByRole("button", { name: /^LangChain/ }));
  await user.type(
    await view.findByLabelText("Agent address"),
    "https://agent.example.com/ag-ui",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]).toMatchObject({
    name: "Business Intelligence",
    roleDescription: BI.instructions,
    endpoint: "https://agent.example.com/ag-ui",
    harness: "langgraph",
  });
  await waitFor(() =>
    expect(grantsSent).toEqual(["agent_new skill:explain-figure"]),
  );
});

/*
 * A BOT'S HOW-TO ANSWER LINKS NEW BOT WITH THE AGENT'S ADDRESS FILLED IN. FOUND IN DOGFOODING (17 Dec
 * 2026, Mark): asked to connect an outside AG-UI agent, a Bot said a key was needed and wrote out a
 * checklist. Connecting one stays the person's to do, as adding a custom connector is in Claude and
 * ChatGPT, so the answer now links the screen with the address in it. The link fills in and never
 * submits: the person names the Bot, picks the framework and presses Create Bot.
 *
 * Through the real path: the card's own link (`ScreenLink`) with the address the server encodes, the
 * Bots page's own search schema (`botsPageSearch`), and the sheet. An address shaped like the one in
 * the report: an AWS Bedrock AgentCore runtime whose ARN is percent-encoded inside the path, with a
 * query. The account number is made up.
 */
const AGENTCORE =
  "https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A123456789012%3Aruntime%2FResearch_Agent-abc123/invocations?qualifier=DEFAULT";

/** The Bots page as its route draws New Bot from its address, beside a card's link to it. */
async function bots(link: string) {
  const root = createRootRoute({
    component: () => (
      <>
        <ScreenLink label="Open Bots" to={link} />
        <Outlet />
      </>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/bots",
    validateSearch: botsPageSearch,
    component: function Page() {
      // This router isn't the app's registered one, so its search is typed here from the schema.
      const search = page.useSearch() as unknown as ReturnType<
        typeof botsPageSearch.parse
      >;
      return (
        <NewBotSheet
          agentAddress={search.agentAddress}
          onClose={() => {}}
          onCreated={() => {}}
          open={search.new === true || search.agentAddress !== undefined}
        />
      );
    },
  });
  edition = "team";
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      // Where the conversation with the card is: any page but Bots.
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => null,
      }),
      page,
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("link", { name: "Open Bots" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots"));
  return { view, user, router };
}

/** The link the server's guide gives: the Bots page, with the address as one encoded parameter. */
function linkTo(address: string): string {
  return `/bots?agentAddress=${encodeURIComponent(address)}`;
}

test("the guide's link opens New Bot to connect the agent, its address filled in, and sends nothing until Create Bot", async () => {
  const { view, user } = await bots(linkTo(AGENTCORE));
  expect(await view.findByRole("heading", { name: "New Bot" })).toBeTruthy();
  // The address it was opened with, said above the name exactly as it was given.
  expect(view.getByTestId("new-bot-agent-address").textContent).toContain(
    AGENTCORE,
  );
  // Never a Bot that runs here from this sheet: the first step goes on to the agent.
  expect(view.queryByRole("button", { name: "Create Bot" })).toBeNull();
  // And no model to pick, since an agent somebody runs picks its own.
  expect(view.queryByText("Default model")).toBeNull();
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Name is required.",
  );
  await user.type(view.getByLabelText("Name"), "Research Agent");
  await user.click(view.getByRole("button", { name: "Continue" }));
  await user.click(
    await view.findByRole("button", { name: /^An agent you already run/ }),
  );
  const address = (await view.findByLabelText(
    "Agent address",
  )) as HTMLInputElement;
  expect(address.value).toBe(AGENTCORE);
  // The key is the person's to type, and optional: the link never carries one.
  expect((view.getByLabelText(/^Key/) as HTMLInputElement).value).toBe("");
  // Nothing was tried or made on the way here.
  await settle();
  expect(dialled).toEqual([]);
  expect(creates).toEqual([]);

  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(dialled).toEqual([AGENTCORE]);
  expect(creates[0]).toMatchObject({
    name: "Research Agent",
    endpoint: AGENTCORE,
  });
  expect(creates[0]?.auth).toBeUndefined();
});

test("the address step keeps what the person changes in the linked address", async () => {
  const { view, user } = await bots(linkTo("https://agent.example.com/ag-ui"));
  await user.type(await view.findByLabelText("Name"), "Mine");
  await user.click(view.getByRole("button", { name: /^Bring your own agent/ }));
  await user.click(view.getByRole("button", { name: /^LangChain/ }));
  const address = (await view.findByLabelText(
    "Agent address",
  )) as HTMLInputElement;
  expect(address.value).toBe("https://agent.example.com/ag-ui");
  await user.clear(address);
  await user.type(address, "https://other.example.com/ag-ui");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.endpoint).toBe("https://other.example.com/ag-ui");
});

/*
 * Only an address the Agent address field takes, with no secret in it, is filled in. Anything else in
 * the link is dropped and the page opens as it would without it: never a `javascript:` address, never
 * a name and password before the host.
 */
test.each([
  ["a script", "javascript:alert(1)"],
  [
    "a name and password before the host",
    "https://me:secret@agent.example.com/ag-ui",
  ],
  ["another protocol", "ftp://agent.example.com/ag-ui"],
  ["words", "my agent"],
  [
    "an address longer than browsers take",
    `https://agent.example.com/${"a".repeat(2100)}`,
  ],
])("a link with %s opens Bots with no sheet", async (_, value) => {
  const { view } = await bots(linkTo(value));
  await settle();
  expect(view.queryByRole("heading", { name: "New Bot" })).toBeNull();
  expect(linkedAgentAddress(value)).toBeUndefined();
});

test("a number the router reads from the link is not an address", () => {
  expect(botsPageSearch.parse({ agentAddress: 123 })).toEqual({
    agentAddress: undefined,
  });
  expect(botsPageSearch.parse({ agentAddress: AGENTCORE })).toEqual({
    agentAddress: AGENTCORE,
  });
  // The page's own New Bot still opens as it always did.
  expect(botsPageSearch.parse({ new: true })).toMatchObject({ new: true });
});
