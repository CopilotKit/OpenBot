import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { botTemplate } from "@openbot/shared/bot-templates";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BLANK_INSTRUCTIONS } from "@/lib/agents/new-bot";
import type { Bot } from "@/lib/api/generated/model";
import {
  deploymentCapabilitiesQueryOptions,
  redesignQueryOptions,
} from "@/lib/deployment/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { GIVEABLE_APPS_PATH, giveableAppsResponse } from "./bot-grants-api";
import {
  answerBotsList,
  BOTS_PATH,
  botOperationPath,
  botPath,
  botResponse,
} from "./bots-api";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";

/*
 * `import.meta.glob` is Vite's, and `bun test` has no Vite: a brand with a vendored mark resolves to
 * something drawable, one without to null, as the sheet's tests stub it.
 */
await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: (id: string | null | undefined) =>
    id ? `data:image/svg+xml,${id}` : null,
}));

const { NewBotSheet } = await import("@/components/agents/new-bot-sheet");
const { BotMaker } = await import("@/components/bots/bot-maker");

/**
 * New Bot in the new design, through the real dialog against a stubbed server: what it refuses as a
 * name, what a template fills in and takes back, the apps a new Bot starts without and is sent as
 * refused, a duplicate's name and what it changes on the copy, Escape as Back, and today's sheet
 * wherever the server doesn't offer the new design.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A Bot that runs on OpenBot, as the list and the server answer it. */
function botOf(id: string, name: string, extra: Partial<Bot> = {}): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: `You are ${name}.`,
    avatarSeed: id,
    visibility: "private",
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    builtIn: false,
    mine: true,
    canManage: true,
    pinned: false,
    hidden: false,
    ...extra,
  } as Bot;
}

const originalFetch = global.fetch;
let listed: Bot[] = [];
let giveable: {
  key: string;
  displayName: string;
  logo: null;
  account: "personal";
}[] = [];
let creates: Record<string, unknown>[] = [];
let given: string[] = [];
let takenBack: string[] = [];
let duplicated: string[] = [];
let duplicateBodies: unknown[] = [];
let changes: { path: string; body: Record<string, unknown> }[] = [];
/** Whether a Bot can run inside OpenBot here (getDeployment's `builtInBots`). */
let builtIn = true;
/** Whether Bot Admin is offered here (getDeployment's `botAdmin`). */
let botAdmin = false;
/** Each Bot's INSTRUCTIONS.md, as getBotDetermined answers it where Bot Admin is offered. */
let instructionsFiles: Record<string, string> = {};
/** Each replaceBotInstructions sent: the Bot's address and its body. */
let fileWrites: { path: string; body: unknown }[] = [];
/** The edition OpenBot runs as (getDeployment's `edition`). */
let edition: "team" | "personal" = "team";
/** Whether a change may carry only what changed (getDeployment's `partialBotChanges`). */
let partialBotChanges = false;
/** Every request that changes something, by method and address, whoever it went to. */
let writes: string[] = [];

beforeEach(() => {
  appQueryClient.clear();
  builtIn = true;
  botAdmin = false;
  edition = "team";
  partialBotChanges = false;
  writes = [];
  instructionsFiles = {};
  fileWrites = [];
  listed = [];
  giveable = [];
  creates = [];
  given = [];
  takenBack = [];
  duplicated = [];
  duplicateBodies = [];
  changes = [];
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") writes.push(`${method} ${path}`);
      if (path === DEPLOYMENT_PATH)
        return Response.json({
          ...deploymentBody({ edition, builtInBots: builtIn }),
          botAdmin,
          partialBotChanges,
        });
      // getBotDetermined answers for every Bot wherever Bot Admin is offered, edited or not.
      const folder = [...listed.map((bot) => bot.id), "agent_copy"].find(
        (id) => path === `${botPath(id)}/determined`,
      );
      if (botAdmin && folder && method === "GET")
        return Response.json(determinedFolder(folder));
      if (path === `${botPath("agent_copy")}/determined/instructions`) {
        fileWrites.push({ path, body });
        instructionsFiles.agent_copy = body.text;
        return Response.json(determinedFolder("agent_copy").instructions);
      }
      const list = answerBotsList(input, init, { visible: listed });
      if (list) return list;
      if (path === BOTS_PATH && method === "POST") {
        creates.push(body);
        return botResponse(botOf("agent_new", body.name), 201);
      }
      if (path.startsWith(GIVEABLE_APPS_PATH))
        return giveableAppsResponse(giveable);
      if (path.endsWith("/give") && method === "POST") {
        given.push(path);
        return Response.json({ given: [] });
      }
      if (path.endsWith("/take-back") && method === "POST") {
        takenBack.push(path);
        return Response.json({ takenBack: [] });
      }
      const source = listed.find(
        (bot) => path === botOperationPath(bot.id, "duplicate"),
      );
      if (source && method === "POST") {
        duplicated.push(source.id);
        duplicateBodies.push(body);
        // The server names the copy its own way; the dialog renames it to what the person chose.
        return botResponse(
          botOf("agent_copy", `${source.name} (copy)`, {
            roleDescription: source.roleDescription,
            avatarSeed: "agent_copy",
            // Carried over as the source has them, so the test sees what the dialog changes.
            visibility: source.visibility,
            isolated: source.isolated,
            // A copy keeps the original's own instructions as its own, as the server copies them;
            // never `instructions`, which marks the starter Bot alone.
            ...(typeof (source.ownInstructions ?? source.instructions) ===
            "string"
              ? {
                  ownInstructions:
                    source.ownInstructions ?? source.instructions,
                  ownInstructionsInUse: true,
                }
              : {}),
          }),
          201,
        );
      }
      if (path === botPath("agent_copy")) {
        if (method === "PATCH") changes.push({ path, body });
        return botResponse(
          botOf("agent_copy", body?.name ?? "agent copy", body ?? {}),
        );
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

/**
 * A Bot's determined/ folder as getBotDetermined answers it: its INSTRUCTIONS.md and no skills. As the
 * server keeps it, the file is always there (`supported`); until somebody edits it, nothing is stored
 * and it shows what the Bot runs on (`edited` false).
 */
function determinedFolder(botId: string) {
  const bot = listed.find((each) => each.id === botId);
  const filed = instructionsFiles[botId];
  return {
    botId,
    instructions: {
      path: "INSTRUCTIONS.md",
      supported: true,
      text:
        filed ??
        (bot
          ? (bot.ownInstructions ?? bot.instructions ?? bot.roleDescription)
          : ""),
      edited: filed !== undefined,
      editedBy: filed === undefined ? null : { id: "maya", name: "Maya Chen" },
      editedAt: filed === undefined ? null : "2026-12-29T15:30:00Z",
      maxLength: 20000,
    },
    skills: [],
  };
}

async function draw(screen: ReactNode, redesign = true) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
  // The server offers the new design (getDeployment's `redesign`).
  queryClient.setQueryData(redesignQueryOptions().queryKey, redesign);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => screen }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  return { view, user, router };
}

/** Long enough for what a press started to reach `fetch`. */
async function settle(ms = 60) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

test("Create refuses a missing name and a name in use, whatever its case, at the name", async () => {
  listed = [botOf("agent_1", "Expense Review")];
  const created: string[] = [];
  const { view, user } = await draw(
    <NewBotSheet
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const name = await view.findByLabelText("Name");
  await settle();
  const create = view.getByRole("button", { name: "Create Bot" });

  await user.click(create);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Give your Bot a name.",
  );
  expect(name.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(name));

  await user.type(name, "  expense   REVIEW ");
  expect(view.queryByRole("alert")).toBeNull();
  await user.click(create);
  expect((await view.findByRole("alert")).textContent).toBe(
    "That name is in use. Choose a different one.",
  );
  expect(creates).toHaveLength(0);

  await user.clear(name);
  await user.type(name, "  Travel   Desk ");
  await user.click(create);
  await waitFor(() => expect(creates).toHaveLength(1));
  // Spaces tidied, blank instructions given the design's default, the finish sent with it.
  expect(creates[0]?.name).toBe("Travel Desk");
  expect(creates[0]?.roleDescription).toBe(BLANK_INSTRUCTIONS);
  expect(creates[0]?.visibility).toBe("private");
  expect(typeof creates[0]?.finish).toBe("string");
  await waitFor(() => expect(created).toEqual(["agent_new"]));
});

test("a template fills the form once and its × takes back only what it wrote", async () => {
  listed = [botOf("agent_1", "Plan My Day")];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  const name = await view.findByLabelText("Name");
  await settle();
  await user.type(name, "Morning");
  const before = document
    .querySelector("#botBuilder form")
    ?.getAttribute("data-finish");

  await user.click(view.getByRole("button", { name: "Templates" }));
  expect(view.getByRole("heading", { name: "Templates" })).toBeTruthy();
  const plan = botTemplate("plan-my-day");
  if (!plan) throw new Error("Plan My Day is in the library");
  await user.click(view.getByRole("radio", { name: /^Plan My Day/ }));

  // Back on About with the template's words, a free name, and its colour.
  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Plan My Day 2",
  );
  const guide = view.getByLabelText("Instructions") as HTMLTextAreaElement;
  expect(guide.value).toBe(plan.instructions);
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe("yellow");
  // Focus returns to what opened the screen.
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Templates" }),
  );

  // The person's own edit stays when the template goes; the template's name goes back to theirs.
  await user.type(guide, " Keep it short.");
  await user.click(
    view.getByRole("button", { name: "Remove Plan My Day template" }),
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Morning",
  );
  expect(
    (view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe(`${plan.instructions} Keep it short.`);
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe(before ?? "");
});

test("a colour the person chose stays through a template and is the one the Bot is made in", async () => {
  listed = [];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  const orb = view.getByRole("button", { name: /^Choose orb color/ });
  await user.click(orb);
  await user.click(await view.findByRole("button", { name: "Lagoon" }));
  // A new colour shows with the palette still open; the chosen one again closes it, back on the orb.
  expect(
    view.getByRole("button", { name: "Lagoon" }).getAttribute("aria-pressed"),
  ).toBe("true");
  await user.click(view.getByRole("button", { name: "Lagoon" }));
  expect(view.queryByRole("group", { name: "Orb color" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Choose orb color, Lagoon" }),
    ),
  );

  await user.click(view.getByRole("button", { name: "Templates" }));
  await user.click(view.getByRole("radio", { name: /^Plan My Day/ }));
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe("teal");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.finish).toBe("teal");
});

test("connectors start off, the Bot is made with none of them, and only the ones turned on are given", async () => {
  giveable = [
    { key: "gmail", displayName: "Gmail", logo: null, account: "personal" },
    { key: "slack", displayName: "Slack", logo: null, account: "personal" },
  ];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  const row = view.getByRole("button", { name: /^Connectors & computer/ });
  expect(row.textContent).toContain("None");
  await user.click(row);
  const gmail = await view.findByRole("switch", { name: "Gmail" });
  const slack = view.getByRole("switch", { name: "Slack" });
  expect(gmail.getAttribute("aria-checked")).toBe("false");
  expect(slack.getAttribute("aria-checked")).toBe("false");
  await user.click(slack);
  expect(slack.getAttribute("aria-checked")).toBe("true");
  await user.click(view.getByRole("button", { name: "Done" }));
  expect(
    view.getByRole("button", { name: /^Connectors & computer/ }).textContent,
  ).toContain("1");

  await user.type(view.getByLabelText("Name"), "Inbox Helper");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(given).toHaveLength(1));
  expect(given[0]).toContain("slack");
  // Made with none of the person's apps, so an app left off needs no take-back of its own.
  expect(creates[0]?.connectedApps).toBe("none");
  expect(takenBack).toEqual([]);
});

test("a duplicate is named as a copy, made by the server, then changed to what the dialog says", async () => {
  const source = botOf("agent_src", "Expense Review", {
    roleDescription: "Check receipts.",
    finish: "teal",
    visibility: "public",
  });
  listed = [source, botOf("agent_2", "expense review copy")];
  giveable = [
    { key: "gmail", displayName: "Gmail", logo: null, account: "personal" },
    { key: "slack", displayName: "Slack", logo: null, account: "personal" },
  ];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={source}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const name = (await view.findByLabelText("Name")) as HTMLInputElement;
  // Named against the person's list, even when it arrives after the dialog opened.
  await waitFor(() => expect(name.value).toBe("Expense Review copy 2"));
  expect(
    (view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe("Check receipts.");
  expect(
    document.querySelector("#botBuilder form")?.getAttribute("data-finish"),
  ).toBe("teal");
  await settle();
  // The copy's accounts start off like a new Bot's; the person ticks the ones it may use.
  await user.click(
    view.getByRole("button", { name: /^Connectors & computer/ }),
  );
  const gmail = await view.findByRole("switch", { name: "Gmail" });
  expect(gmail.getAttribute("aria-checked")).toBe("false");
  await user.click(view.getByRole("switch", { name: "Slack" }));
  await user.click(view.getByRole("button", { name: "Done" }));

  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  // The copy is made with none of the person's apps; the one turned on is given to it.
  expect(duplicateBodies).toEqual([{ connectedApps: "none" }]);
  expect(takenBack).toEqual([]);
  expect(given).toHaveLength(1);
  expect(given[0]).toContain("agent_copy");
  expect(given[0]).toContain("slack");
  expect(duplicated).toEqual(["agent_src"]);
  expect(creates).toHaveLength(0);
  expect(changes).toHaveLength(1);
  expect(changes[0]?.body.name).toBe("Expense Review copy 2");
  expect(changes[0]?.body.finish).toBe("teal");
  // Shared with the organization, the source; the copy starts private.
  expect(changes[0]?.body.visibility).toBe("private");
});

/*
 * A copy's Instructions are what the original is told, never its What it does in their place, and an
 * edit goes where the copy keeps them. Found 1 Jan 2027: the dialog showed the original's description
 * as its Instructions and saved an edit as the copy's description, so what the copy is told never
 * changed.
 */
test("a copy shows the instructions its original is told, and an edit replaces the copy's INSTRUCTIONS.md", async () => {
  botAdmin = true;
  const source = botOf("agent_src", "Expense Review", {
    roleDescription: "Checks receipts.",
  });
  instructionsFiles = { agent_src: "Never guess an amount." };
  listed = [source];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={source}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const guide = (await view.findByLabelText(
    "Instructions",
  )) as HTMLTextAreaElement;
  await waitFor(() => expect(guide.value).toBe("Never guess an amount."));
  expect(guide.readOnly).toBe(false);
  await user.type(guide, " Cite the receipt.");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  expect(fileWrites).toEqual([
    {
      path: `${botPath("agent_copy")}/determined/instructions`,
      body: { text: "Never guess an amount. Cite the receipt." },
    },
  ]);
  // What it does stays the original's (an older server is sent the whole Bot, as it was).
  expect(
    changes.every(
      (change) =>
        change.body.roleDescription === undefined ||
        change.body.roleDescription === "Checks receipts.",
    ),
  ).toBe(true);
});

/*
 * The starter Bot keeps its instructions apart from What it does, and so does its copy. Before the
 * server took `ownInstructions`, New Bot showed them read-only: a copy of the everyday Bot couldn't
 * be told anything else without Bot Admin, which the personal edition doesn't have.
 */
const STARTER = botOf("agent_src", "Everyday", {
  roleDescription: "Your everyday Bot.",
  instructions: "Keep every answer to three bullets.",
  ownInstructions: "Keep every answer to three bullets.",
  ownInstructionsInUse: true,
  builtIn: true,
});

test("in the personal edition, a copy of the starter Bot takes edited Instructions as its own, and the starter is sent nothing", async () => {
  edition = "personal";
  partialBotChanges = true;
  listed = [STARTER];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={STARTER}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const guide = (await view.findByLabelText(
    "Instructions",
  )) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(guide.value).toBe("Keep every answer to three bullets."),
  );
  expect(guide.readOnly).toBe(false);
  expect(guide.hasAttribute("aria-describedby")).toBe(false);
  await user.clear(guide);
  await user.type(guide, "Answer in one line.");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  // One change to the copy: its own instructions, and not What it does.
  expect(changes).toHaveLength(1);
  expect(changes[0]?.body.ownInstructions).toBe("Answer in one line.");
  expect(changes[0]?.body).not.toHaveProperty("roleDescription");
  expect(changes[0]?.body).not.toHaveProperty("instructions");
  expect(fileWrites).toEqual([]);
  // Nothing went to the starter Bot but the request that copies it.
  expect(writes.filter((write) => write.includes(botPath(STARTER.id)))).toEqual(
    [`POST ${botOperationPath(STARTER.id, "duplicate")}`],
  );
});

/*
 * Where Bot Admin is offered, the original has an INSTRUCTIONS.md nobody has edited (as General
 * Assistant had on staging, 2 Jan 2027): it only shows what the Bot runs on, so an edit goes to the
 * copy's own instructions, never to a file the original doesn't follow.
 */
test("with Bot Admin, a copy of a Bot whose INSTRUCTIONS.md nobody edited takes edited Instructions as its own", async () => {
  botAdmin = true;
  partialBotChanges = true;
  listed = [STARTER];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={STARTER}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const guide = (await view.findByLabelText(
    "Instructions",
  )) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(guide.value).toBe("Keep every answer to three bullets."),
  );
  await user.clear(guide);
  await user.type(guide, "Answer in one line.");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  expect(fileWrites).toEqual([]);
  expect(changes).toHaveLength(1);
  expect(changes[0]?.body.ownInstructions).toBe("Answer in one line.");
  expect(changes[0]?.body).not.toHaveProperty("roleDescription");
});

test("a copy of the starter Bot whose Instructions aren't touched sends neither them nor its description", async () => {
  listed = [STARTER];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={STARTER}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const guide = (await view.findByLabelText(
    "Instructions",
  )) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(guide.value).toBe("Keep every answer to three bullets."),
  );
  await settle();
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  expect(changes.every((change) => !("ownInstructions" in change.body))).toBe(
    true,
  );
  expect(
    changes.every(
      (change) =>
        change.body.roleDescription === undefined ||
        change.body.roleDescription === "Your everyday Bot.",
    ),
  ).toBe(true);
  expect(fileWrites).toEqual([]);
});

test("a copy of a Bot that runs on What it does changes it there when its instructions are edited", async () => {
  const source = botOf("agent_src", "Expense Review", {
    roleDescription: "Check receipts.",
  });
  listed = [source];
  const created: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      copyFrom={source}
      onClose={() => {}}
      onCreated={(id) => created.push(id)}
      open
    />,
  );
  const guide = (await view.findByLabelText(
    "Instructions",
  )) as HTMLTextAreaElement;
  await waitFor(() => expect(guide.value).toBe("Check receipts."));
  await user.type(guide, " Flag duplicates.");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(created).toEqual(["agent_copy"]));
  expect(changes[0]?.body.roleDescription).toBe(
    "Check receipts. Flag duplicates.",
  );
  expect(fileWrites).toEqual([]);
});

test("a Bot made opens its main chat, and its page when the chat can't open", async () => {
  const { BotMakerHost } = await import("@/components/bots/bot-maker-host");
  const { openBotMaker, closeBotMaker } = await import("@/lib/bot-maker");
  const opened: string[] = [];
  let chatOpens = true;
  const stub = global.fetch;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      if (path === `${BOTS_PATH}/agent_new/main-conversation`) {
        opened.push(path);
        if (!chatOpens) return new Response(null, { status: 503 });
        return Response.json({
          conversation: {
            id: "chan_main",
            name: "",
            kind: "main",
            botIds: ["agent_new"],
            visibility: "private",
            createdAt: "2026-12-31T00:00:00Z",
            updatedAt: "2026-12-31T00:00:00Z",
          },
          created: false,
        });
      }
      return stub(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );

  for (const [opens, lands] of [
    [true, "/channel/chan_main"],
    [false, "/bots/agent_new"],
  ] as const) {
    chatOpens = opens;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
    queryClient.setQueryData(redesignQueryOptions().queryKey, true);
    const root = createRootRoute({ component: () => <BotMakerHost /> });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/channel/$channelId",
        }),
        createRoute({ getParentRoute: () => root, path: "/bots/$agentId" }),
      ]),
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    act(() => openBotMaker());
    await user.type(await view.findByLabelText("Name"), `Travel ${lands}`);
    await settle();
    await user.click(view.getByRole("button", { name: "Create Bot" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(lands));
    act(() => closeBotMaker());
    cleanup();
  }
  expect(opened).toHaveLength(2);
});

test("New Bot opens over the page it is pressed on, and closing returns focus to it; without the new design it is today's link", async () => {
  const { BotMakerHost } = await import("@/components/bots/bot-maker-host");
  const { NewBotButton } = await import("@/components/bots/new-bot-button");
  const { closeBotMaker } = await import("@/lib/bot-maker");
  for (const redesign of [true, false]) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await queryClient.prefetchQuery(deploymentCapabilitiesQueryOptions());
    queryClient.setQueryData(redesignQueryOptions().queryKey, redesign);
    const root = createRootRoute({
      component: () => (
        <>
          <NewBotButton>New Bot</NewBotButton>
          <BotMakerHost />
        </>
      ),
    });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/planning"] }),
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/planning" }),
        createRoute({ getParentRoute: () => root, path: "/bots" }),
      ]),
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    if (!redesign) {
      // Today's button is a link to the Bots page with New Bot open.
      const link = await view.findByRole("button", { name: "New Bot" });
      expect(link.getAttribute("href")).toBe("/bots?new=true");
      cleanup();
      continue;
    }
    const button = await view.findByRole("button", { name: "New Bot" });
    await user.click(button);
    await view.findByRole("dialog");
    expect(router.state.location.pathname).toBe("/planning");
    expect(router.state.location.searchStr).toBe("");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
    act(() => closeBotMaker());
    cleanup();
  }
});

test("Escape goes back one level at a time, and focus returns to the row that opened each screen", async () => {
  const closed: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      onClose={() => closed.push("closed")}
      onCreated={() => {}}
      open
    />,
  );
  await view.findByLabelText("Name");
  await settle();
  await user.click(view.getByRole("button", { name: /^Model/ }));
  expect(view.getByRole("heading", { name: "Model" })).toBeTruthy();
  await user.click(view.getByRole("button", { name: /^Connect an agent/ }));
  expect(view.getByRole("heading", { name: "Connect an agent" })).toBeTruthy();

  await user.keyboard("{Escape}");
  expect(view.getByRole("heading", { name: "Model" })).toBeTruthy();
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /^Connect an agent/ }),
  );
  await user.keyboard("{Escape}");
  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /^Model/ }),
  );
  expect(closed).toEqual([]);
  await user.keyboard("{Escape}");
  expect(closed).toEqual(["closed"]);
});

/*
 * WHAT TODAY'S SHEET SAID, KEPT IN THE DIALOG. Each note was in today's New Bot and missing from the
 * new design's dialog; each is held here in the state it belongs to.
 */

test("with built-in hosting off, About says why and the Bot can only be a connected agent", async () => {
  builtIn = false;
  const { view } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await waitFor(() =>
    expect(document.querySelector('[data-note="hosting"]')).not.toBeNull(),
  );
  expect(
    view.getByRole("button", { name: /^Connected agent/ }).textContent,
  ).toContain("AG-UI");
});

test("a chosen template's note says what it needs and the skills it brings", async () => {
  const plan = botTemplate("plan-my-day");
  if (!plan) throw new Error("Plan My Day is in the library");
  const { view } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open template={plan} />,
  );
  const guide = await view.findByLabelText("Instructions");
  const note = document.getElementById("mkTemplateNote");
  expect(note?.textContent).toContain(plan.needs);
  for (const skill of plan.skills)
    expect(note?.textContent).toContain(`/${skill.slug}`);
  expect(guide.getAttribute("aria-describedby")).toBe("mkTemplateNote");
  // Without a template there is no note.
  await userEvent.click(
    view.getByRole("button", { name: "Remove Plan My Day template" }),
  );
  expect(document.getElementById("mkTemplateNote")).toBeNull();
});

test("opened from an agent's link, About names the address it came with", async () => {
  const { view } = await draw(
    <BotMaker
      agentAddress="https://agent.example.com/ag-ui"
      onClose={() => {}}
      onCreated={() => {}}
      open
    />,
  );
  await view.findByLabelText("Name");
  const note = document.querySelector('[data-note="agent-link"]');
  expect(note?.textContent).toContain("https://agent.example.com/ag-ui");
  expect(view.getByRole("button", { name: /^Connected agent/ })).toBeTruthy();
});

test("Model says what the default model does, and Connect an agent shows the frameworks it takes", async () => {
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  await user.click(view.getByRole("button", { name: /^Model/ }));
  expect(document.getElementById("mkModelHelp")).not.toBeNull();
  const connect = view.getByRole("button", { name: /^Connect an agent/ });
  expect(connect.querySelectorAll("img[data-mark]").length).toBe(4);
});

test("the framework list chooses a framework, fills the address step for it and makes the Bot on it", async () => {
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await user.type(await view.findByLabelText("Name"), "Research Agent");
  await settle();
  await user.click(view.getByRole("button", { name: /^Model/ }));
  await user.click(view.getByRole("button", { name: /^Connect an agent/ }));
  // AG-UI to start with, and the docs for the frameworks that need trusting.
  expect(
    view.getByRole("button", { name: /^Framework/ }).textContent,
  ).toContain("AG-UI");
  await user.click(view.getByRole("button", { name: /^Framework/ }));
  expect(view.getByRole("heading", { name: "Framework" })).toBeTruthy();
  const radios = view.getAllByRole("radio");
  expect(radios.length).toBeGreaterThan(5);
  // Each framework with its mark or its reserved space, and its sentence.
  const mastra = view.getByRole("radio", { name: /^Mastra/ });
  expect(mastra.querySelector("small")?.textContent).toBeTruthy();
  await user.click(mastra);

  // Back on Connect, on Mastra, focus on the row that opened the list.
  expect(view.getByRole("heading", { name: "Connect an agent" })).toBeTruthy();
  const row = view.getByRole("button", { name: /^Framework/ });
  expect(row.textContent).toContain("Mastra");
  expect(document.activeElement).toBe(row);
  const address = view.getByLabelText("Agent address") as HTMLInputElement;
  expect(address.placeholder).toContain("mastra");
  const docs = document.querySelector('[data-note="framework-docs"] a');
  expect(docs?.getAttribute("href")).toEndWith("#mastra");

  await user.type(address, "https://mastra.example.com");
  await user.click(view.getByRole("button", { name: "Use agent" }));
  expect(
    view.getByRole("button", { name: /^Connected agent/ }).textContent,
  ).toContain("Mastra");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.harness).toBe("mastra");
  expect(creates[0]?.endpoint).toBe("https://mastra.example.com");
});

test("Connectors says whose account a connector uses, and Routines keeps its hint and its way there", async () => {
  giveable = [
    {
      key: "routines",
      displayName: "Routines",
      logo: null,
      account: "personal",
    },
    { key: "gmail", displayName: "Gmail", logo: null, account: "personal" },
  ];
  const { view, user } = await draw(
    <BotMaker onClose={() => {}} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  await user.click(
    view.getByRole("button", { name: /^Connectors & computer/ }),
  );
  await view.findByRole("switch", { name: "Gmail" });
  expect(document.querySelector('[data-note="asker-account"]')).not.toBeNull();
  const routines = view
    .getByRole("switch", { name: "Routines" })
    .closest(".mk-switch");
  expect(
    routines?.querySelector('a[href="/routines"]')?.textContent,
  ).toBeTruthy();
  expect(
    view
      .getByRole("switch", { name: "Gmail" })
      .closest(".mk-switch")
      ?.querySelector("a"),
  ).toBeNull();
});

/*
 * Found on the staging walk: with no accounts, Connectors & computer said "Add accounts in
 * Connectors in the sidebar", and in the new design Connectors is in Settings. The sentence is the
 * design's, and its Connectors is the page itself, one press away, closing New Bot so it shows.
 */
test("with no accounts, Connectors & computer links the Connectors page and closes New Bot to show it", async () => {
  giveable = [];
  let closed = 0;
  const { view, user, router } = await draw(
    <BotMaker onClose={() => closed++} onCreated={() => {}} open />,
  );
  await view.findByLabelText("Name");
  await settle();
  await user.click(
    view.getByRole("button", { name: /^Connectors & computer/ }),
  );
  await view.findByRole("heading", { name: "Connectors & computer" });
  expect(view.queryByRole("switch")).toBeNull();
  const explanation = document.querySelector(".mk-explanation");
  expect(explanation?.textContent).not.toMatch(/sidebar/i);
  const link = within(explanation as HTMLElement).getByRole("link", {
    name: "Connectors",
  });
  expect(link.getAttribute("href")).toBe("/connections");
  await user.click(link);
  expect(closed).toBe(1);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/connections"),
  );
});

test("Browse all searches the library, filters by category, shows a template's details and uses it", async () => {
  const closed: string[] = [];
  const { view, user } = await draw(
    <BotMaker
      onClose={() => closed.push("closed")}
      onCreated={() => {}}
      open
    />,
  );
  await view.findByLabelText("Name");
  await settle();
  await user.click(view.getByRole("button", { name: "Templates" }));
  await user.click(view.getByRole("button", { name: /^Browse all/ }));
  expect(view.getByRole("heading", { name: "Browse templates" })).toBeTruthy();
  const list = () => view.getByRole("list", { name: "Templates" });
  const all = list().querySelectorAll("li").length;
  expect(all).toBe(5);

  const search = view.getByRole("searchbox", { name: "Search templates" });
  expect(document.activeElement).toBe(search);
  await user.type(search, "meeting briefing");
  await waitFor(() => expect(list().querySelectorAll("li").length).toBe(1));
  // Nothing matches: no list, and the count says none.
  await user.type(search, "zzz");
  expect(view.queryByRole("list", { name: "Templates" })).toBeNull();
  await user.type(search, "{Backspace}".repeat("meeting briefingzzz".length));
  await waitFor(() => expect(list().querySelectorAll("li").length).toBe(all));

  const research = view.getByRole("button", { name: "Research" });
  await user.click(research);
  expect(research.getAttribute("aria-pressed")).toBe("true");
  expect(list().querySelectorAll("li").length).toBeLessThan(all);
  await user.click(research);
  expect(list().querySelectorAll("li").length).toBe(all);

  const status = botTemplate("status-update");
  if (!status) throw new Error("Status Update is in the library");
  await user.click(view.getByRole("button", { name: /^Status Update/ }));
  expect(view.getByRole("heading", { name: "Status Update" })).toBeTruthy();
  expect(
    view.getByRole("list", { name: "Skills it brings" }).textContent,
  ).toContain(`/${status.skills[0]?.slug}`);

  // Escape is Back: to the list, on the row that opened the details.
  await user.keyboard("{Escape}");
  expect(view.getByRole("heading", { name: "Browse templates" })).toBeTruthy();
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /^Status Update/ }),
  );
  await user.click(view.getByRole("button", { name: /^Status Update/ }));
  await user.click(view.getByRole("button", { name: "Use template" }));

  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Status Update",
  );
  expect(
    (view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe(status.instructions);
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Remove Status Update template" }),
  );
  expect(closed).toEqual([]);
});

test("without the new design, New Bot is today's sheet", async () => {
  const { view } = await draw(
    <NewBotSheet onClose={() => {}} onCreated={() => {}} open />,
    false,
  );
  await view.findByLabelText("Name");
  expect(
    view.getByRole("button", { name: /^Bring your own agent/ }),
  ).toBeTruthy();
  expect(document.getElementById("botBuilder")).toBeNull();
});
