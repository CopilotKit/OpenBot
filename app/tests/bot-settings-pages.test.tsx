import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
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
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { AgentProfile } from "@/lib/agents/queries";
import type { TeamBot } from "@/lib/api/generated/model";
import { seesAudit } from "@/lib/bot-admin/access";
import { teamBotLink } from "@/lib/team-bots";
import { queryClient } from "@/query-client";
import {
  BOTS_PATH,
  botOperationPath,
  botPath,
  botResponse,
  lifecycleOf,
  lifecycleResponse,
  noContent,
  type SentRequest,
  sentRequest,
  TEAM_BOTS_PATH,
  teamBotOf,
  teamBotPath,
} from "./bots-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * The new design's own pages of Bot settings, through the real side panel and the real API calls:
 * Sharing's three choices and People and teams, Activity's conversations, Memory's facts and Add
 * fact, and the Bot's artifacts. Each asserts what reached the server and where a row leads.
 */

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const ORG = "/api/v2/organizations/default";

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
  avatarSeed: "g",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

function conversation(id: string, summary: string, lastMessageAt: string) {
  return {
    id,
    name: BOT.name,
    botIds: [BOT.id],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt,
    summary,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: BOT.id,
    createdAt: "2026-12-01T09:00:00Z",
    pinned: false,
    lastReadAt: lastMessageAt,
    canRename: true,
    task: false,
    work: [],
  };
}

function memory(id: string, content: string, formedByBotId: string | null) {
  return {
    id,
    content,
    provenance: formedByBotId ? BOT.name : "You",
    sourceId: null,
    enabled: true,
    reviewState: "reviewed",
    formedBy: formedByBotId ? "bot" : "person",
    formedByBotId,
    sourceApp: null,
    sourceLink: null,
    observedAt: null,
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-01T09:00:00Z",
  };
}

/** The server, for one Bot: what it reads, and each write it took. */
function serving(
  bot: AgentProfile,
  writes: SentRequest[],
  {
    published = [],
    listFilters = true,
    reads = [],
    instructionsFile,
    botAdmin = false,
    role = "member",
    instructionsElsewhere = false,
  }: {
    /** Whether the Bot keeps its instructions elsewhere (the Chief of Staff): a change to them is refused. */
    instructionsElsewhere?: boolean;
    /** The person's role in the organization: only an admin reads a Bot's audit log. */
    role?: "admin" | "member";
    /** Whether Bot Admin is offered, which Share conversations is part of. */
    botAdmin?: boolean;
    published?: TeamBot[];
    listFilters?: boolean;
    /** Its INSTRUCTIONS.md, where the Bot keeps one (Bot Admin's determined/ folder). */
    instructionsFile?: string;
    /** Every read, to see what was asked of the server. */
    reads?: string[];
  } = {},
) {
  // An edited INSTRUCTIONS.md is what the Bot runs on, and the server says so on its own instructions.
  let current: AgentProfile =
    botAdmin &&
    instructionsFile !== undefined &&
    typeof bot.ownInstructions === "string"
      ? { ...bot, ownInstructionsInUse: false }
      : { ...bot };
  let teamBots = [...published];
  let sharing = {
    botId: bot.id,
    shareConversations: false,
    shareLearning: false,
    conversationAudience: "everyone",
    defaultConversationLevel: "read",
    defaultLearning: { teaches: true, benefits: true },
    principals: [],
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    if (sent.method === "GET") reads.push(sent.path);
    if (path === `${ORG}/deployment`)
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign: true,
        listFilters,
        botAdmin,
      });
    if (path === `${ORG}/people/me`)
      return Response.json({
        person: {
          id: "dana",
          email: "dana@example.com",
          name: "Dana Fresh",
          needsName: false,
          image: null,
          role,
          onboarding: null,
        },
        openbotVersion: "main-20261231-1",
      });
    // Bot Admin's audit log: the server refuses anybody but an admin.
    if (path === `${botPath(bot.id)}/audit-log`) {
      if (role !== "admin")
        return Response.json(
          { status: 403, code: "PERMISSION_DENIED", title: "Forbidden" },
          { status: 403 },
        );
      return Response.json({
        entries: [
          ["c2", "team_bot.published", "2026-12-30T10:00:00Z", "Ana Ruiz"],
          ["c1", "bot.updated", "2026-12-29T09:00:00Z", "Omar Haddad"],
        ].map(([id, eventType, at, name]) => ({
          id,
          kind: "change",
          eventType,
          at,
          actor: { type: "person", id: `user_${id}`, name },
          runId: null,
          conversation: null,
          details: {},
        })),
        nextCursor: null,
        total: 2,
        totalIsAtLeast: false,
        retention: { auditDays: 365, conversationDays: 90 },
      });
    }
    if (path === `${botPath(bot.id)}/sharing` && sent.method === "GET")
      return Response.json(sharing);
    if (path === `${botPath(bot.id)}/sharing` && sent.method === "PATCH") {
      writes.push(sent);
      sharing = { ...sharing, ...(sent.body as Partial<typeof sharing>) };
      return Response.json(sharing);
    }
    if (path === botPath(bot.id) && sent.method === "GET")
      return botResponse(current);
    if (path === botPath(bot.id) && sent.method === "PATCH") {
      writes.push(sent);
      const change = sent.body as Partial<AgentProfile>;
      // updateBot's 409, as the spec gives it, for ownInstructions on such a Bot.
      if (instructionsElsewhere && "ownInstructions" in change)
        return Response.json(
          {
            type: "https://open.bot/errors/bot-instructions-unsupported",
            title: "This Bot keeps its instructions elsewhere.",
            status: 409,
            detail:
              "This Bot keeps its instructions on its own screen. Change them there.",
            code: "BOT_INSTRUCTIONS_UNSUPPORTED",
            category: "conflict",
            retryable: false,
            requestId: "req_test",
            traceId: "trace_test",
          },
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      current = { ...current, ...change };
      return botResponse(current);
    }
    if (path === BOTS_PATH && sent.method === "GET")
      return Response.json({ bots: [current], nextCursor: null });
    /*
     * getBotDetermined as the server answers it wherever Bot Admin is offered: every Bot that runs
     * inside OpenBot has an INSTRUCTIONS.md (`supported`). Until somebody edits it, nothing is stored
     * and it shows what the Bot runs on today (`edited` false); once edited, it is what the Bot runs
     * on. Staging answered General Assistant so on 2 Jan 2027, with `ownInstructionsInUse` true.
     */
    if (path === `${botPath(bot.id)}/determined` && botAdmin)
      return Response.json({
        botId: bot.id,
        instructions: {
          path: "INSTRUCTIONS.md",
          supported: true,
          text:
            instructionsFile ??
            current.ownInstructions ??
            current.instructions ??
            current.roleDescription,
          edited: instructionsFile !== undefined,
          editedBy:
            instructionsFile === undefined
              ? null
              : { id: "maya", name: "Maya Chen" },
          editedAt:
            instructionsFile === undefined ? null : "2026-12-29T15:30:00Z",
          maxLength: 20000,
        },
        skills: [],
      });
    if (path === botOperationPath(bot.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(bot.id));
    if (path === TEAM_BOTS_PATH && sent.method === "GET")
      return Response.json({ teamBots, nextCursor: null });
    // publishTeamBot: who it is published to, answered as the server lists it.
    if (path === teamBotPath(bot.id) && sent.method === "PUT") {
      writes.push(sent);
      const publication = sent.body as {
        audience: "team" | "people";
        emails: string[];
        groups: string[];
        teams: string[];
      };
      const teamBot = teamBotOf(bot.id, bot.name, {
        audience: publication.audience,
        people: publication.emails,
        groups: publication.groups,
        teams: publication.teams,
      });
      teamBots = [...teamBots.filter((one) => one.botId !== bot.id), teamBot];
      return Response.json({
        teamBot,
        sharedApps: { approved: [], needsApproval: [] },
      });
    }
    if (path === teamBotPath(bot.id) && sent.method === "DELETE") {
      writes.push(sent);
      teamBots = teamBots.filter((one) => one.botId !== bot.id);
      return noContent();
    }
    if (path === `${ORG}/conversations` && sent.method === "GET")
      return Response.json({
        conversations: [
          conversation("older", "Weekly funnel report", "2026-12-30T10:35:00Z"),
          conversation(
            "newer",
            "Enterprise pipeline impact",
            "2026-12-30T10:48:00Z",
          ),
        ],
        nextCursor: null,
      });
    if (path === `${ORG}/people/me/memories` && sent.method === "GET")
      return Response.json({
        memories: [
          memory("m1", "The week starts on Monday.", bot.id),
          memory("m2", "Prefers short answers.", null),
          memory("m3", "Reports go out on Friday.", "sales"),
        ],
        nextCursor: null,
      });
    if (path === `${ORG}/people/me/memories` && sent.method === "POST") {
      writes.push(sent);
      const { content } = sent.body as { content: string };
      return Response.json(memory("m4", content, null), { status: 201 });
    }
    if (path === `${ORG}/artifacts` && sent.method === "GET")
      return Response.json({
        artifacts: [
          {
            id: "a1",
            title: "Activation by channel",
            kind: "page",
            visibility: "private",
            owner: { id: "dana", name: "Dana" },
            source: { conversationId: "newer" },
            pinned: false,
            canEdit: true,
            canDelete: true,
            canShare: true,
            createdAt: "2026-12-30T10:00:00Z",
            updatedAt: "2026-12-30T10:00:00Z",
          },
        ],
        nextCursor: null,
      });
    if (sent.method !== "GET") writes.push(sent);
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function Opener() {
  const panel = useSidePanel();
  return (
    <button
      onClick={() =>
        openBotSettings(panel, { botId: BOT.id, chatId: "chat-1" })
      }
      type="button"
    >
      Open Bot settings
    </button>
  );
}

let shownRouter: { state: { location: { pathname: string } } } | null = null;

/**
 * The Bot settings opener in the new design's frame. Resolves once the panel views the frame warms
 * have loaded, as on a person's page before they press (./panel-views.ts).
 */
async function draw() {
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <Opener />
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  shownRouter = router;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await panelViewsLoaded();
  return view;
}

/** Open Bot settings, then the page its row `row` opens, titled `title`. */
async function openPage(
  view: ReturnType<typeof render>,
  row: string,
  title: string,
) {
  fireEvent.click(
    await view.findByRole("button", { name: "Open Bot settings" }),
  );
  const panel = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  await within(panel).findByText("Growth Analyst");
  fireEvent.click(
    within(panel).getByRole("button", { name: new RegExp(`^${row}`) }),
  );
  return view.findByRole("complementary", { name: title });
}

test("Setup shows what the Bot is told in Bot Admin's order: INSTRUCTIONS.md, then its instructions, then What it does", async () => {
  const told = async () => {
    const setup = await openPage(await draw(), "Setup", "Setup");
    return setup.querySelector("[data-instructions]");
  };

  // INSTRUCTIONS.md is Bot Admin's: the server serves it only where Bot Admin is offered.
  serving(BOT, [], {
    botAdmin: true,
    instructionsFile: "Read the funnel weekly.",
  });
  let shown = await told();
  await waitFor(() =>
    expect(shown?.textContent).toBe("Read the funnel weekly."),
  );
  cleanup();
  queryClient.clear();

  serving(BOT, []);
  shown = await told();
  expect(shown?.textContent).toBe("Compare equal periods.");
  cleanup();
  queryClient.clear();

  // A Bot that keeps no instructions of its own: What it does stands in, as in Bot Admin.
  const without: AgentProfile = { ...BOT };
  delete without.instructions;
  serving(without, []);
  shown = await told();
  expect(shown?.textContent).toBe("Signups, activation and retention");
});

/*
 * A copy of the starter Bot, as the server answers it to its owner: instructions of its own, kept
 * apart from What it does, and no `instructions`, which mark the starter alone. Before updateBot took
 * `ownInstructions`, Setup showed What it does for it and Edit setup had no Instructions field, so
 * what it is told couldn't be read or changed outside Bot Admin.
 */
const COPY: AgentProfile = (() => {
  const copy: AgentProfile = {
    ...BOT,
    builtIn: false,
    ownInstructions: "Compare equal periods.",
    ownInstructionsInUse: true,
  };
  delete copy.instructions;
  return copy;
})();

/**
 * Open Setup, let `onSetup` look at it while it is drawn (Edit setup takes its place), then open Edit
 * setup and wait for its form.
 */
async function openEditSetup(
  view: ReturnType<typeof render>,
  onSetup: (setup: HTMLElement) => Promise<void> = async () => {},
) {
  const setup = await openPage(view, "Setup", "Setup");
  await onSetup(setup);
  fireEvent.click(
    await within(setup).findByRole("button", { name: /^Edit setup/ }),
  );
  const page = await view.findByRole("complementary", { name: "Edit setup" });
  await within(page).findByRole("textbox", { name: "Name" });
  return page;
}

/** What Setup says the Bot is told, once it says `text`. */
const tells = (text: string) => async (setup: HTMLElement) =>
  waitFor(() =>
    expect(setup.querySelector("[data-instructions]")?.textContent).toBe(text),
  );

test("Setup shows a copy's own instructions, Edit setup has them in Instructions, and a save sends only them", async () => {
  const writes: SentRequest[] = [];
  serving(COPY, writes);
  const view = await draw();
  const page = await openEditSetup(view, tells("Compare equal periods."));
  const field = (await within(page).findByRole("textbox", {
    name: "Instructions",
  })) as HTMLTextAreaElement;
  expect(field.value).toBe("Compare equal periods.");
  expect(
    (
      within(page).getByRole("textbox", { name: "What it does" }) as
        | HTMLTextAreaElement
        | HTMLInputElement
    ).value,
  ).toBe("Signups, activation and retention");

  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(field, "Compare the same weekdays.");
  await user.click(within(page).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ method: "PATCH", path: botPath(BOT.id) });
  expect(writes[0]?.body).toEqual({
    ownInstructions: "Compare the same weekdays.",
  });
});

test("a What it does edit in Edit setup sends only What it does, and leaves the instructions as they are", async () => {
  const writes: SentRequest[] = [];
  serving(COPY, writes);
  const view = await draw();
  const page = await openEditSetup(view);
  await within(page).findByRole("textbox", { name: "Instructions" });
  const does = within(page).getByRole("textbox", { name: "What it does" });
  const user = userEvent.setup({ document });
  await user.clear(does);
  await user.type(does, "Retention only");
  await user.click(within(page).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({ roleDescription: "Retention only" });
});

test("where INSTRUCTIONS.md has taken over, Edit setup has no second Instructions field and the file keeps its row", async () => {
  serving(COPY, [], {
    botAdmin: true,
    instructionsFile: "Read the funnel weekly.",
  });
  const view = await draw();
  const page = await openEditSetup(view, tells("Read the funnel weekly."));
  expect(
    within(page).queryByRole("textbox", { name: "Instructions" }),
  ).toBeNull();
});

/*
 * Where Bot Admin is offered, every Bot that runs inside OpenBot has an INSTRUCTIONS.md, shown with
 * what the Bot runs on until somebody edits it. Only an edited file takes over. Found on staging,
 * 2 Jan 2027: Edit setup took any INSTRUCTIONS.md for one that had taken over, so General Assistant
 * (its own instructions, in use) and a Bot running on What it does both had no Instructions field.
 */
test("under Bot Admin, a Bot whose INSTRUCTIONS.md nobody has edited keeps Instructions in Edit setup", async () => {
  const writes: SentRequest[] = [];
  serving(COPY, writes, { botAdmin: true });
  let view = await draw();
  let page = await openEditSetup(view, tells("Compare equal periods."));
  const field = (await within(page).findByRole("textbox", {
    name: "Instructions",
  })) as HTMLTextAreaElement;
  expect(field.value).toBe("Compare equal periods.");
  const user = userEvent.setup({ document });
  await user.type(field, " Always.");
  await user.click(within(page).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({
    ownInstructions: "Compare equal periods. Always.",
  });
  cleanup();
  queryClient.clear();

  // A Bot that runs on What it does, which the person may change: its Instructions start from it.
  const plain: AgentProfile = { ...BOT, builtIn: false };
  delete plain.instructions;
  serving(plain, [], { botAdmin: true });
  view = await draw();
  page = await openEditSetup(view, tells("Signups, activation and retention"));
  expect(
    (
      (await within(page).findByRole("textbox", {
        name: "Instructions",
      })) as HTMLTextAreaElement
    ).value,
  ).toBe("Signups, activation and retention");
});

test("a Bot that keeps its instructions elsewhere refuses them, and the refusal is on the Instructions field", async () => {
  const writes: SentRequest[] = [];
  serving(COPY, writes, { instructionsElsewhere: true });
  const view = await draw();
  const page = await openEditSetup(view);
  const field = await within(page).findByRole("textbox", {
    name: "Instructions",
  });
  const user = userEvent.setup({ document });
  await user.type(field, " Always.");
  await user.click(within(page).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
  const said = field.getAttribute("aria-describedby");
  expect(said).toBeTruthy();
  expect(page.querySelector(`[id="${said}"]`)?.textContent).toBeTruthy();
  expect(writes).toHaveLength(1);
});

test("Sharing's choices: Everyone makes the Bot public, Only you makes it private and takes back its publication", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes, {
    published: [
      teamBotOf(BOT.id, BOT.name, {
        audience: "people",
        people: ["ana@example.com"],
      }),
    ],
  });
  const view = await draw();
  const page = await openPage(view, "Sharing", "Sharing");
  const choices = await within(page).findByRole("group", {
    name: "Who can use this Bot",
  });
  const onlyYou = within(choices).getByRole("button", { name: /^Only you/ });
  const everyone = within(choices).getByRole("button", {
    name: /^Everyone in/,
  });
  // Published to people: neither "Only you" nor "Everyone" is the one chosen.
  await waitFor(() => expect(onlyYou.hasAttribute("disabled")).toBe(false));
  expect(onlyYou.getAttribute("aria-pressed")).toBe("false");
  expect(everyone.getAttribute("aria-pressed")).toBe("false");
  expect(
    within(choices).getByRole("button", { name: /^People and teams/ })
      .textContent,
  ).toContain("1 person");

  fireEvent.click(everyone);
  await waitFor(() =>
    expect(writes[0]).toMatchObject({
      method: "PATCH",
      path: botPath(BOT.id),
      body: { visibility: "public" },
    }),
  );
  await waitFor(() =>
    expect(everyone.getAttribute("aria-pressed")).toBe("true"),
  );

  fireEvent.click(onlyYou);
  await waitFor(() =>
    expect(writes.map((write) => [write.method, write.path])).toEqual([
      ["PATCH", botPath(BOT.id)],
      ["PATCH", botPath(BOT.id)],
      ["DELETE", teamBotPath(BOT.id)],
    ]),
  );
  expect(writes[1]?.body).toMatchObject({ visibility: "private" });
  await waitFor(() =>
    expect(onlyYou.getAttribute("aria-pressed")).toBe("true"),
  );
});

test("Sharing keeps Share conversations: the switch, then Read or Read & reply for everyone with access, as Bot Admin's card sets them", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes, { botAdmin: true });
  const view = await draw();
  const page = await openPage(view, "Sharing", "Sharing");
  const share = await within(page).findByRole("switch", {
    name: "Share conversations",
  });
  expect(share.getAttribute("aria-checked")).toBe("false");
  // What the Bot learns is not shared from here.
  expect(within(page).queryByRole("switch", { name: /learning/i })).toBeNull();

  fireEvent.click(share);
  await waitFor(() =>
    expect(writes[0]).toMatchObject({
      method: "PATCH",
      path: `${botPath(BOT.id)}/sharing`,
      body: { shareConversations: true },
    }),
  );
  const level = await within(page).findByRole("combobox", {
    name: "Level for everyone with access",
  });
  expect(level.textContent).toBe("Read");
  await waitFor(() => expect(level.hasAttribute("data-disabled")).toBe(false));
  const user = userEvent.setup({ document });
  await user.click(level);
  expect(
    (await view.findAllByRole("option")).map((option) => option.textContent),
  ).toEqual(["Read", "Read & reply"]);
  await user.click(view.getByRole("option", { name: "Read & reply" }));
  await waitFor(() =>
    expect(writes[1]).toMatchObject({
      method: "PATCH",
      body: { defaultConversationLevel: "read_reply" },
    }),
  );
  await waitFor(() => expect(level.textContent).toBe("Read & reply"));
  expect(share.getAttribute("aria-checked")).toBe("true");
});

test("Bot settings' Sharing row counts who the Bot is published to", async () => {
  serving(BOT, [], {
    published: [
      teamBotOf(BOT.id, BOT.name, {
        audience: "people",
        people: ["ana@example.com"],
        teams: ["team-sales", "team-ops"],
      }),
    ],
  });
  const view = await draw();
  fireEvent.click(
    await view.findByRole("button", { name: "Open Bot settings" }),
  );
  const panel = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  await waitFor(() =>
    expect(
      within(panel).getByRole("button", { name: /^Sharing/ }).textContent,
    ).toContain("1 person, 2 teams"),
  );
});

test("without Bot Admin, Sharing offers no Share conversations, as today's Bot page doesn't", async () => {
  serving(BOT, []);
  const page = await openPage(await draw(), "Sharing", "Sharing");
  await within(page).findByRole("group", { name: "Who can use this Bot" });
  expect(
    within(page).queryByRole("switch", { name: "Share conversations" }),
  ).toBeNull();
});

test("People and teams: with nobody left chosen, Save takes back the publication and returns to Sharing", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes, {
    published: [
      teamBotOf(BOT.id, BOT.name, {
        audience: "people",
        people: ["ana@example.com"],
      }),
    ],
  });
  const view = await draw();
  const sharing = await openPage(view, "Sharing", "Sharing");
  fireEvent.click(
    await within(sharing).findByRole("button", { name: /^People and teams/ }),
  );
  const grants = await view.findByRole("complementary", {
    name: "People and teams",
  });
  fireEvent.click(
    await within(grants).findByRole("button", {
      name: "Remove ana@example.com",
    }),
  );
  fireEvent.click(within(grants).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes.map((write) => [write.method, write.path])).toEqual([
      ["DELETE", teamBotPath(BOT.id)],
    ]),
  );
  await view.findByRole("complementary", { name: "Sharing" });
  expect(shownRouter?.state.location.pathname).toBe("/");
});

test("People and teams publishes to the whole organization, as today's Audience does, and Copy link copies the link that gives", async () => {
  const writes: SentRequest[] = [];
  const copied: string[] = [];
  // Set up before the clipboard below: user-event puts a clipboard of its own on the page.
  const user = userEvent.setup({ document });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  serving(BOT, writes);
  const view = await draw();
  const sharing = await openPage(view, "Sharing", "Sharing");
  // Not published: no link yet, and the old Published and Publish sections are not on the page.
  await within(sharing).findByRole("group", { name: "Who can use this Bot" });
  expect(
    within(sharing).queryByRole("button", { name: /^Copy link/ }),
  ).toBeNull();
  expect(
    within(sharing).queryByRole("heading", { name: "Published" }),
  ).toBeNull();
  expect(
    within(sharing).queryByRole("button", { name: /^Audience/ }),
  ).toBeNull();

  fireEvent.click(
    within(sharing).getByRole("button", { name: /^People and teams/ }),
  );
  const grants = await view.findByRole("complementary", {
    name: "People and teams",
  });
  const to = await within(grants).findByRole("combobox", {
    name: "Published to",
  });
  await user.click(to);
  expect(
    (await view.findAllByRole("option")).map((option) => option.textContent),
  ).toEqual([
    "Specific people or teams",
    expect.stringMatching(/^Everyone in /),
  ]);
  await user.click(view.getByRole("option", { name: /^Everyone in / }));
  fireEvent.click(within(grants).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes.map((write) => [write.method, write.path])).toEqual([
      ["PUT", teamBotPath(BOT.id)],
    ]),
  );
  // Published to everyone changes nobody's access: the Bot stays as it was, no PATCH.
  expect(writes[0]?.body).toMatchObject({
    audience: "team",
    emails: [],
    teams: [],
  });

  const back = await view.findByRole("complementary", { name: "Sharing" });
  const copy = await within(back).findByRole("button", { name: /^Copy link/ });
  fireEvent.click(copy);
  await waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]?.endsWith(teamBotLink(BOT.id, null))).toBe(true);
  await within(back).findByRole("button", { name: /^Copied/ });
});

test("a published Bot not yet named for others says so on People and teams; a public one not published says publishing gives a link", async () => {
  serving(BOT, [], {
    published: [
      teamBotOf(BOT.id, BOT.name, {
        audience: "people",
        people: ["ana@example.com"],
        visibleToTeam: false,
      }),
    ],
  });
  let page = await openPage(await draw(), "Sharing", "Sharing");
  await waitFor(() =>
    expect(
      within(page).getByRole("button", { name: /^People and teams/ })
        .textContent,
    ).toContain("can't see it until it has a real name and a description"),
  );
  cleanup();
  queryClient.clear();

  serving({ ...BOT, visibility: "public" }, []);
  page = await openPage(await draw(), "Sharing", "Sharing");
  await waitFor(() =>
    expect(
      within(page).getByRole("button", { name: /^People and teams/ })
        .textContent,
    ).toContain("Publish it to get a link to share."),
  );
});

test("an isolated Bot's Sharing says its users share its computer; somebody who can't change it is told who can", async () => {
  serving({ ...BOT, isolated: true, isolationActive: true }, []);
  const view = await draw();
  const page = await openPage(view, "Sharing", "Sharing");
  expect(
    await within(page).findByText(/share its computer, including files/),
  ).toBeTruthy();
  cleanup();
  queryClient.clear();

  serving({ ...BOT, canManage: false, mine: false }, []);
  const theirs = await openPage(await draw(), "Sharing", "Sharing");
  await within(theirs).findByText(/Its owner manages access/);
  expect(
    within(theirs).queryByRole("group", { name: "Who can use this Bot" }),
  ).toBeNull();
});

test("Activity lists the Bot's conversations, the most recent first, each opening its conversation", async () => {
  const reads: string[] = [];
  serving(BOT, [], { reads });
  const view = await draw();
  const page = await openPage(view, "Activity", "Activity");
  const section = await within(page).findByRole("region", {
    name: "Conversations",
  });
  const links = await within(section).findAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/channel/newer",
    "/channel/older",
  ]);
  // Read from the server for this Bot, not picked out of the list already loaded.
  expect(
    reads.some(
      (read) =>
        read.startsWith(`${ORG}/conversations?`) &&
        read.includes("botId=growth"),
    ),
  ).toBe(true);
});

/** What the server says this person may do with the Bot (`viewerAccess`), as it answers getBot. */
function viewing(
  role: "owner" | "bot_admin" | null,
  canSeeAudit: boolean,
): AgentProfile["viewerAccess"] {
  return {
    role,
    canEdit: role !== null,
    canDelete: role === "owner",
    canShare: role !== null,
    canManageAccess: role !== null,
    canTransferOwnership: role === "owner",
    canSeeAudit,
  };
}

test("Activity's Changes: an org admin reads the changes made to the Bot from its audit log; its owner and a member get no Changes section and no read", async () => {
  const reads: string[] = [];
  // An organization admin who doesn't own the Bot: the server lets them read the log.
  serving({ ...BOT, mine: false, viewerAccess: viewing(null, true) }, [], {
    botAdmin: true,
    role: "admin",
    reads,
  });
  const page = await openPage(await draw(), "Activity", "Activity");
  const changes = await within(page).findByRole("region", { name: "Changes" });
  const rows = await within(changes).findAllByRole("listitem");
  expect(rows.map((row) => row.getAttribute("data-entry"))).toEqual([
    "team_bot.published",
    "bot.updated",
  ]);
  expect(rows[0]?.textContent).toContain("Ana Ruiz");
  expect(
    reads.some(
      (read) =>
        read.startsWith(`${botPath(BOT.id)}/audit-log?`) &&
        read.includes("kind=changes"),
    ),
  ).toBe(true);
  cleanup();
  queryClient.clear();

  for (const [who, bot] of [
    // Its owner, a member of the organization: not the server's to show the log to.
    ["owner", { ...BOT, viewerAccess: viewing("owner", false) }],
    // A member it is shared with, on an older server that sends no viewerAccess.
    ["member", { ...BOT, mine: false, canManage: false }],
  ] as const) {
    const theirReads: string[] = [];
    serving(bot, [], { botAdmin: true, role: "member", reads: theirReads });
    const theirs = await openPage(await draw(), "Activity", "Activity");
    await within(theirs).findByRole("region", { name: "Conversations" });
    expect([
      who,
      within(theirs).queryByRole("region", { name: "Changes" }),
    ]).toEqual([who, null]);
    expect(theirReads.some((read) => read.includes("/audit-log"))).toBe(false);
    cleanup();
    queryClient.clear();
  }
});

test("seesAudit follows the server's canSeeAudit, and without it only an org admin where Bot Admin is offered", () => {
  // The server's verdict wins, whatever the role in the app says.
  expect(
    seesAudit({ viewerAccess: viewing("owner", false) }, true, "admin"),
  ).toBe(false);
  expect(seesAudit({ viewerAccess: viewing(null, true) }, true, "member")).toBe(
    true,
  );
  // An older server: an org admin where Bot Admin is offered, and nobody where it isn't.
  expect(seesAudit({}, true, "admin")).toBe(true);
  expect(seesAudit({}, true, "owner")).toBe(true);
  expect(seesAudit({}, false, "admin")).toBe(false);
  expect(seesAudit({}, true, "member")).toBe(false);
});

test("Memory lists what this Bot formed; Add fact says what's wrong on the field, then saves one fact for every Bot", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes);
  const view = await draw();
  const page = await openPage(view, "Memory", "Memory");
  await within(page).findByText("The week starts on Monday.");
  // Another Bot's fact, and one every Bot shares, are not this Bot's own.
  expect(within(page).queryByText("Reports go out on Friday.")).toBeNull();
  expect(within(page).queryByText("Prefers short answers.")).toBeNull();
  expect(
    within(page)
      .getByRole("link", { name: /Manage shared facts/ })
      .getAttribute("href"),
  ).toBe("/settings/memory");

  fireEvent.click(within(page).getByRole("button", { name: /^Add fact/ }));
  const form = await view.findByRole("complementary", { name: "Add fact" });
  const field = within(form).getByRole("textbox");
  const submit = within(form).getByRole("button", { name: "Add fact" });

  fireEvent.click(submit);
  const empty = await within(form).findByRole("alert");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(field.getAttribute("aria-describedby")).toBe(empty.id);

  const user = userEvent.setup({ document });
  await user.type(field, "the week starts on monday.");
  // Typing clears what was wrong.
  expect(field.getAttribute("aria-invalid")).toBeNull();
  await user.click(submit);
  await within(form).findByRole("alert");
  expect(writes).toEqual([]);

  await user.clear(field);
  await user.type(field, "Quarters start in February.");
  await user.click(submit);
  await waitFor(() =>
    expect(writes[0]).toMatchObject({
      method: "POST",
      path: `${ORG}/people/me/memories`,
      body: { content: "Quarters start in February." },
    }),
  );
  await view.findByRole("complementary", { name: "Memory" });
});

test("Artifacts lists what was made with this Bot where the server narrows by Bot, each opening in the panel, and only All artifacts where it can't", async () => {
  const reads: string[] = [];
  serving(BOT, [], { reads });
  const view = await draw();
  const page = await openPage(view, "Artifacts", "Artifacts");
  const made = await within(page).findByRole("button", {
    name: /^Activation by channel/,
  });
  expect(within(page).getByRole("heading", { name: BOT.name })).toBeTruthy();
  expect(
    reads.some(
      (read) =>
        read.startsWith(`${ORG}/artifacts?`) && read.includes("botId=growth"),
    ),
  ).toBe(true);

  // It opens beside the conversation, in the panel, with Back to the Bot's artifacts.
  fireEvent.click(made);
  const opened = await view.findByRole("complementary", {
    name: "Activation by channel",
  });
  fireEvent.click(within(opened).getByRole("button", { name: "Back" }));
  const again = await view.findByRole("complementary", { name: "Artifacts" });

  // All artifacts is the panel's own list of every artifact, not this Bot's.
  const everyBefore = reads.length;
  fireEvent.click(within(again).getByRole("button", { name: "All artifacts" }));
  await waitFor(() =>
    expect(
      reads
        .slice(everyBefore)
        .some(
          (read) =>
            read.startsWith(`${ORG}/artifacts?`) && !read.includes("botId="),
        ),
    ).toBe(true),
  );
  const every = await view.findByRole("complementary", { name: "Artifacts" });
  expect(
    within(every).queryByRole("button", { name: "All artifacts" }),
  ).toBeNull();
  cleanup();
  queryClient.clear();

  // An older server would list every artifact as this Bot's: none is listed.
  const older: string[] = [];
  serving(BOT, [], { reads: older, listFilters: false });
  const before = await openPage(await draw(), "Artifacts", "Artifacts");
  await within(before).findByRole("button", { name: "All artifacts" });
  expect(
    within(before).queryByRole("button", { name: /^Activation by channel/ }),
  ).toBeNull();
  expect(older.some((read) => read.startsWith(`${ORG}/artifacts`))).toBe(false);
});
