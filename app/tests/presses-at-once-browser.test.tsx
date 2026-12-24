import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getReplaceBotGrantResponseMock } from "@/lib/api/generated/bot-grants/bot-grants.msw";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { BotHandoff } from "@/lib/api/generated/model";
import type { DesktopAppUpdate, DesktopStatus } from "@/lib/desktop/queries";
import { expectSettled } from "../../tests/support/settled-read";
import { ME_PATH, meResponse } from "./accounts-api";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { bundle } from "./artifacts-screens.harness";
import {
  botAppPath,
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import {
  answerBotsList,
  botOperationPath,
  botPath,
  botResponse,
  callbackTokenResponse,
  handoffResponse,
} from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  LEARNING,
  learningConfigurationBody,
  learningContract,
  page as listPage,
  overviewBody,
  personLearning,
  proposalBody,
  proposalDetailBody,
  reviewBody,
  runBody,
  served,
  spaceBody,
  testId,
} from "./learning-api";
import { still } from "./page-still";
import {
  AT_ONCE_MS,
  alerts,
  type Deferred,
  deferred,
  engines,
  HeldServer,
  openScreen,
  type Press,
  pressUntil,
  type Shown,
  shoot,
  shots,
  shows,
  style,
  THEMES,
  type Theme,
  timings,
} from "./press-at-once.harness";
import { setDefaultTimeout, test } from "./renderer-crash";
import { ROUTINES_PATH, routineRunsPath } from "./schedules-api";
import { SKILLS_PATH, skillsResponse } from "./skills-api";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * A press answers in the frame it was made in, and the work goes on behind it: a Bot's key for
 * tools and the Bots it can ask, a routine's Run now, Learning's Learn now, a proposal approved and
 * Approve new skills automatically (in Skills and in Admin), and This computer's Restart, Stop,
 * Check for updates and the update banner's close.
 *
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up on the screen"): each of
 * these waited, after the server had answered, for every list it touched to be read again, a second
 * round trip, before the page said what the server had said. A Bot's switch for another Bot stayed
 * where it was until then, and pressing one greyed out every one of them. Run now kept saying
 * "Starting…" until every routine had been read again; Restart kept saying "Restarting…" until
 * Docker had sampled every container's memory.
 *
 * So, with the server held (each write, then the read after it, kept waiting by the test):
 *
 * - a switch shows its new place in the frame it is pressed in, dimmed while the server has not
 *   answered, solid on the server's answer with the read after it still out, and only its own row
 *   waits; a switch the server refuses goes back, and the page says the server's reason;
 * - a button says it is working at once, and the page says what the server answered as soon as it
 *   answered, with every read after it still out; a refusal puts the button back with the reason;
 * - a proposal is never shown approved before the server says so: Approve waits, and the dialog says
 *   "Published" on the server's answer, not after the lists are read again.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/presses-at-once-browser.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_TIMINGS=1 each press is also timed against a server that takes 1500 ms to save and
 * 1500 ms to read, from the press to the frame where its answer shows, and printed. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved before and after its press, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORGANIZATION = "/api/v2/organizations/default";
const TOKEN = "obk_live_4f9a2c7e1b";
const REFUSED = "Only an admin can change this Bot.";
const DESKTOP_REFUSED = "The container engine isn't answering.";

const bot = (id: string, name: string, title: string) => ({
  ...getGetBotResponseMock().bot,
  id,
  name,
  title,
  avatarSeed: id,
  hidden: false,
  mine: true,
  canManage: true,
  hasCallbackToken: false,
  keyFromOpenBot: false,
});

const ROUTINE = {
  id: "routine-1",
  botId: "planner",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "Europe/Madrid",
  instruction: "Send me a summary of yesterday's new leads",
  title: "Morning leads",
  conversation: {
    id: "conversation-1",
    name: "Planner",
    title: "Leads",
    gone: false,
  },
  enabled: true,
  nextRunAt: "2099-01-01T08:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
};

const GMAIL = {
  key: "composio-gmail",
  displayName: "Gmail",
  logo: null,
  account: "personal" as const,
};
const NOTION = {
  key: "notion",
  displayName: "Notion",
  logo: null,
  account: "personal" as const,
};
/** Skills of yours, for your own Bots. */
const SKILLS = [
  { slug: "tide-report", title: "Tide report", summary: "Tides for the week." },
  {
    slug: "weekly-digest",
    title: "Weekly digest",
    summary: "What moved this week.",
  },
];

const PERSONAL_PROPOSAL = testId("p-own");
const ADMIN_PROPOSAL = testId("p-org");

const STATUS: DesktopStatus = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [{ name: "app", memoryBytes: 410_000_000 }],
  containers: [{ name: "openbot-postgres-1", memoryBytes: 220_000_000 }],
  intelligenceStack: "local-abc",
  intelligenceContainers: [
    { name: "k3d-local-abc-server-0", memoryBytes: 1_200_000_000 },
  ],
  engine: "docker",
  root: "/Users/sam/OpenBot",
  appPort: 3010,
  version: "1.2.12",
  build: "v1.2.12 (b214c97e)",
};

/** The server and the desktop app, as these screens reach them. */
class Server extends HeldServer {
  planner = bot("planner", "Planner", "Plans the week");
  roster = [
    this.planner,
    bot("research", "Research", "Reads the sources"),
    bot("writer", "Writer", "Writes it up"),
  ];
  /*
   * Planner may ask Research and Writer already: the panel draws a row, with its switch, only for a
   * Bot it may ask (or one switched on this visit), and finds any other Bot by typing.
   */
  handoff: BotHandoff = {
    enabled: true,
    canGrant: true,
    grantable: true,
    reachable: ["research", "writer"],
  };
  runs: unknown[] = [];
  /** The person's own review: one proposal waiting, one run finished, nothing approved by itself. */
  autoApprove = false;
  ownProposalStatus = "pending_review";
  ownRun = runBody({ id: testId("run-0") });
  adminProposalStatus = "pending_review";
  adminRuns: unknown[] = [runBody({ id: testId("run-a") })];
  readiness = "ready";
  offer: DesktopAppUpdate = {
    version: null,
    current: "1.2.12",
    installing: null,
    updatesItself: true,
    ready: null,
  };
  /** The desktop app refuses its commands with this sentence, when set, as Tauri rejects: a string. */
  desktopRefuse: string | null = null;
  /** The Bot whose Skills and access page is open: yours, holding nothing yet. */
  expenses = bot("expenses", "Expenses", "Finance");
  /** The apps of yours you gave Expenses. */
  given = new Set(["notion"]);
  /** Which Bots carry each skill, as their grants say. */
  carriers: Record<string, Set<string>> = {
    "tide-report": new Set(["research"]),
    "weekly-digest": new Set(),
  };

  write(method: string, url: URL, body: unknown) {
    const path = url.pathname;
    if (path.startsWith("/api/desktop/")) return this.desktop(path, body);
    if (path === botOperationPath("planner", "issue-callback-token")) {
      this.planner = { ...this.planner, hasCallbackToken: true };
      return callbackTokenResponse(TOKEN);
    }
    if (path === botOperationPath("planner", "revoke-callback-token")) {
      this.planner = { ...this.planner, hasCallbackToken: false };
      return botResponse(this.planner);
    }
    for (const app of ["composio-gmail", "notion"]) {
      if (path === `${botAppPath("expenses", app)}/give`) {
        this.given.add(app);
        return Response.json({ given: [] });
      }
      if (path === `${botAppPath("expenses", app)}/take-back`) {
        this.given.delete(app);
        return Response.json({ takenBack: [] });
      }
    }
    const skillGrant = path.match(/\/bots\/([^/]+)\/grants\/skill%3A(.+)$/);
    if (skillGrant) {
      const [, botId = "", slug = ""] = skillGrant;
      const carriers = this.carriers[decodeURIComponent(slug)] ?? new Set();
      if (method === "PUT") carriers.add(botId);
      else carriers.delete(botId);
      return method === "PUT"
        ? Response.json({
            ...getReplaceBotGrantResponseMock(),
            id: `skill:${slug}`,
            kind: "skill",
            ref: slug,
          })
        : new Response(null, { status: 204 });
    }
    if (path.startsWith(`${botGrantsPath("planner")}/`)) {
      const grant = decodeURIComponent(path.split("/").at(-1) ?? "");
      const ref = grant.replace(/^bot:/, "");
      const others = this.handoff.reachable.filter((id) => id !== ref);
      this.handoff = {
        ...this.handoff,
        reachable: method === "PUT" ? [...others, ref] : others,
      };
      return method === "PUT"
        ? Response.json({
            ...getReplaceBotGrantResponseMock(),
            id: grant,
            kind: "bot",
            ref,
          })
        : new Response(null, { status: 204 });
    }
    if (path === `${ROUTINES_PATH}/${ROUTINE.id}/run`) {
      const runId = testId("runnow");
      this.runs.unshift({
        id: runId,
        status: "running",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        source: "run_now",
      });
      return Response.json({ accepted: true, runId }, { status: 202 });
    }
    const own = personLearning("me");
    if (path === own.settings) {
      this.autoApprove = (body as { autoApprove: boolean }).autoApprove;
      return served(learningContract.UpdatePersonLearningSettingsResponse, {
        mode: "closed",
        autoApprove: this.autoApprove,
      });
    }
    if (path === own.runs) {
      this.ownRun = runBody({
        id: testId("run-1"),
        status: "queued",
        createdAt: new Date().toISOString(),
      });
      return served(
        learningContract.StartPersonLearningRunResponse,
        this.ownRun,
      );
    }
    if (path === `${own.proposal(PERSONAL_PROPOSAL)}/approve`) {
      this.ownProposalStatus = "approved";
      return served(learningContract.ApprovePersonLearningProposalResponse, {
        proposalId: PERSONAL_PROPOSAL,
        operation: "add",
        status: "approved",
        publishedSkillId: testId("skill1"),
      });
    }
    if (path === LEARNING.runs) {
      const run = runBody({
        id: testId("run-b"),
        status: "queued",
        createdAt: new Date().toISOString(),
      });
      this.adminRuns = [run, ...this.adminRuns];
      return served(learningContract.StartOrganizationLearningRunResponse, run);
    }
    if (path === `${LEARNING.proposal(ADMIN_PROPOSAL)}/approve`) {
      this.adminProposalStatus = "approved";
      return served(learningContract.ApproveLearningProposalResponse, {
        proposalId: ADMIN_PROPOSAL,
        operation: "add",
        status: "approved",
        publishedSkillId: testId("skill2"),
      });
    }
    return undefined;
  }

  /** What the desktop app answers a command that acts. */
  desktop(path: string, body: unknown) {
    if (this.desktopRefuse)
      return new Response(this.desktopRefuse, { status: 500 });
    const command = path.replace("/api/desktop/", "");
    if (command === "intelligence") {
      this.readiness =
        (body as { action: string }).action === "stop" ? "stopped" : "ready";
      return Response.json({ outcome: "completed" });
    }
    if (command === "check_update")
      return Response.json({ found: "upToDate", current: "1.2.12" });
    if (command === "dismiss_update") {
      this.offer = { ...this.offer, version: null };
      return Response.json(null);
    }
    if (command === "restart") return Response.json(null);
    return new Response(`command ${command} not found`, { status: 500 });
  }

  read(url: URL, body?: unknown) {
    const path = url.pathname;
    // readBots: the Bots a screen names by id (a Bot's handoff rows, a skill's Bots).
    if (path === `${ORGANIZATION}/bots/read`)
      return answerBotsList(
        url.href,
        { method: "POST", body: JSON.stringify(body ?? {}) },
        {
          visible: [
            ...this.roster.map((each) =>
              each.id === "planner" ? this.planner : each,
            ),
            this.expenses,
          ],
        },
      );
    if (path.startsWith("/api/desktop/")) {
      const command = path.replace("/api/desktop/", "");
      if (command === "status") return Response.json(STATUS);
      if (command === "intelligence")
        return Response.json({ readiness: this.readiness });
      if (command === "update_offer") return Response.json(this.offer);
      return new Response(`command ${command} not found`, { status: 500 });
    }
    if (path === botPath("planner")) return botResponse(this.planner);
    if (path === botPath("expenses")) return botResponse(this.expenses);
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "sam",
          name: "Sam Ortiz",
          email: "sam.ortiz@northwind.example",
          role: "member",
        },
      });
    if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
    if (path === GIVEABLE_APPS_PATH)
      return giveableAppsResponse([GMAIL, NOTION]);
    if (path === botAppsPath("expenses"))
      return botAppsResponse(
        [GMAIL, NOTION]
          .filter((app) => this.given.has(app.key))
          .map((app) => appAccess({ ...app, givenByOwner: true })),
      );
    const grantsOf = path.match(/\/bots\/([^/]+)\/grants$/)?.[1];
    if (grantsOf)
      return botGrantsResponse({
        skills: SKILLS.filter(({ slug }) => this.carriers[slug]?.has(grantsOf)),
        bots: grantsOf === "planner" ? this.handoff.reachable : [],
      });
    if (path === SKILLS_PATH)
      return skillsResponse(
        SKILLS.map((skill) => ({
          ...skill,
          ownerUserId: "sam",
          usableOnYourBots: true,
          grantedTo: [...(this.carriers[skill.slug] ?? [])],
        })),
      );
    if (path === botOperationPath("planner", "handoff"))
      return handoffResponse(this.handoff);
    if (path === ROUTINES_PATH)
      return Response.json({ routines: [ROUTINE], nextCursor: null });
    if (path === routineRunsPath(ROUTINE.id))
      return Response.json({ runs: this.runs, nextCursor: null });
    const own = personLearning("me");
    if (path === own.review)
      return served(
        learningContract.GetPersonLearningReviewResponse,
        reviewBody({
          canReview: true,
          autoApprove: this.autoApprove,
          spaces: [
            spaceBody({
              containerId: "user-1",
              proposals: [
                proposalBody({
                  id: PERSONAL_PROPOSAL,
                  title: "Weekly report",
                  status: this.ownProposalStatus,
                }),
              ],
              latestRun: this.ownRun,
            }),
          ],
        }),
      );
    if (path === own.proposal(PERSONAL_PROPOSAL))
      return served(
        learningContract.GetPersonLearningProposalResponse,
        proposalDetailBody({
          id: PERSONAL_PROPOSAL,
          title: "Weekly report",
          status: this.ownProposalStatus,
        }),
      );
    if (path === LEARNING.settings)
      return served(
        learningContract.GetLearningSettingsResponse,
        learningConfigurationBody({
          settings: {
            enabled: true,
            defaultTarget: { containerId: "openbot" },
          },
        }),
      );
    if (path === LEARNING.overview)
      return served(
        learningContract.GetLearningOverviewResponse,
        overviewBody(),
      );
    if (path === LEARNING.proposals)
      return listPage(
        learningContract.ListLearningProposalsResponse,
        "proposals",
        [
          proposalBody({
            id: ADMIN_PROPOSAL,
            title: "Refund steps",
            status: this.adminProposalStatus,
          }),
        ],
      );
    if (path === LEARNING.proposal(ADMIN_PROPOSAL))
      return served(
        learningContract.GetLearningProposalResponse,
        proposalDetailBody({
          id: ADMIN_PROPOSAL,
          title: "Refund steps",
          status: this.adminProposalStatus,
        }),
      );
    if (path === LEARNING.runs)
      return listPage(
        learningContract.ListOrganizationLearningRunsResponse,
        "runs",
        this.adminRuns,
      );
    if (path === `${ORGANIZATION}/bots`)
      return answerBotsList(
        url.href,
        { method: "GET" },
        {
          visible: this.roster.map((each) =>
            each.id === "planner" ? this.planner : each,
          ),
        },
      );
    return undefined;
  }
}

/**
 * The same server, whose review reads can be slow on the way back: each is answered with the
 * choice as it was when the read arrived, and lands only when the test lets it go.
 */
class SlowReviewServer extends Server {
  /** Review reads wait, each on its own gate, while set. */
  holdReviews = false;
  /** The review reads held, oldest first. */
  heldReviews: Deferred[] = [];
  /** Each choice the server saved, in the order it saved them. */
  saved: boolean[] = [];

  override write(method: string, url: URL, body: unknown) {
    if (url.pathname === personLearning("me").settings)
      this.saved.push((body as { autoApprove: boolean }).autoApprove);
    return super.write(method, url, body);
  }

  override async answer(
    method: string,
    url: URL,
    body: string | null,
    headers: Record<string, string> = {},
    bytes: Buffer | null = null,
  ) {
    if (
      this.holdReviews &&
      method === "GET" &&
      url.pathname === personLearning("me").review
    ) {
      const said = this.read(url);
      const gate = deferred();
      this.heldReviews.push(gate);
      await gate.promise;
      return said;
    }
    return super.answer(method, url, body, headers, bytes);
  }

  override releaseAll() {
    super.releaseAll();
    for (const gate of this.heldReviews) gate.release();
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("presses-at-once.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

/** Each screen: where it is, and words it draws once it is ready to press. */
const SCREENS = {
  setup: { path: "/bots/planner/setup", ready: "Reads the sources" },
  routine: { path: "/routines/schedules/routine-1", ready: "Morning leads" },
  skills: { path: "/skills", ready: "Approve new skills automatically" },
  admin: { path: "/admin/learning", ready: "Refund steps" },
  computer: { path: "/settings/computer", ready: "OpenBot's services" },
  access: { path: "/bots/expenses/access", ready: "Your connectors" },
  skill: { path: "/skills/tide-report", ready: "Bots you pick here" },
} as const;
type ScreenName = keyof typeof SCREENS;

const RESEARCH = "Let this Bot ask Research";
const WRITER = "Let this Bot ask Writer";
const AUTO_APPROVE = "Approve new skills automatically";
const RUN_NOW = "Run the routine scheduled Weekdays at 09:00 now";
const LEARN_FROM_RECORDINGS = "Learn from saved recordings";
const GIVE_GMAIL = "Let Expenses use Gmail";
const GIVE_NOTION = "Let Expenses use Notion";
const DIGEST = "Weekly digest";
const TIDES = "Tide report";

/** Whether a Bot's button on a skill's page is filled: the skill is on that Bot. */
const filled = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === name)
        ?.classList.contains("bg-primary") ?? false,
    name,
  );

/**
 * Press the button whose words include `words`, and count the milliseconds to the first frame that
 * shows `shown`: for a row that is itself a button, whose words are its title and its description.
 */
function pressContaining(
  page: Page,
  words: string,
  shown: Shown,
  within = 4_000,
): Promise<number> {
  return page.evaluate(
    async ({ words, shown, within }) => {
      const reader = (
        window as unknown as {
          __reader: { showing: (shown: unknown) => boolean };
        }
      ).__reader;
      const target = [...document.querySelectorAll("button")].find((button) =>
        button.textContent?.includes(words),
      );
      if (!target) throw new Error(`nothing to press: ${words}`);
      const start = performance.now();
      target.click();
      return new Promise<number>((resolve) => {
        const frame = () => {
          const spent = performance.now() - start;
          if (reader.showing(shown)) resolve(spent);
          else if (spent > within) resolve(Number.POSITIVE_INFINITY);
          else requestAnimationFrame(frame);
        };
        frame();
      });
    },
    { words, shown, within },
  );
}

/** Opens a proposal's dialog from its row, and waits for its Approve. */
async function openProposal(page: Page, title: string) {
  await page
    .getByRole("button", { name: new RegExp(title) })
    .first()
    .click();
  await page.getByRole("button", { name: "Approve and publish" }).waitFor();
}

describe.skipIf(!asked)("a press answers at once", () => {
  for (const engine of engines) {
    const open = async (server: Server, screen: ScreenName, theme?: Theme) => {
      const page = await openScreen({
        browser: browserOf(engine),
        script,
        server,
        path: SCREENS[screen].path,
        ready: SCREENS[screen].ready,
        theme,
      });
      // The key for tools is drawn from the Bot's own read, which may answer after the roster.
      if (screen === "setup")
        await page.getByRole("button", { name: "Generate key" }).waitFor();
      // Your skills are drawn once the skills and the Bot's grants are both read.
      if (screen === "access")
        await page.locator(`[role=switch][aria-label="${DIGEST}"]`).waitFor();
      return page;
    };

    /** A test with its page, closed with everything held let go, whatever happens. */
    const withPage =
      (
        screen: ScreenName,
        run: (page: Page, server: Server) => Promise<void>,
      ) =>
      async () => {
        const server = new Server();
        const page = await open(server, screen);
        try {
          await run(page, server);
        } finally {
          server.releaseAll();
          await page.close();
        }
      };

    test(
      `a switch for another Bot moves when pressed, waits on its own row and holds while the server answers, in ${engine}`,
      withPage("setup", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: RESEARCH },
          { switchOf: RESEARCH, checked: false },
        );
        console.log(`[${engine}] Bot switch shown off: ${ms.toFixed(1)} ms`);
        expect(ms).toBeLessThan(AT_ONCE_MS);
        expect(server.written).toEqual([
          `DELETE ${botGrantsPath("planner")}/bot%3Aresearch`,
        ]);
        // Never shown settled before the server says so: dimmed while it has not answered.
        expect(
          await shows(
            page,
            { switchOf: RESEARCH, checked: false, disabled: true },
            0,
          ),
        ).toBe(true);
        // The other Bot's switch can still be pressed.
        expect(
          await shows(
            page,
            { switchOf: WRITER, checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
        // The server answers; every read after it is still out, and the switch is off, solid, its
        // row still there.
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: RESEARCH,
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(
          await shows(
            page,
            { switchOf: RESEARCH, checked: false, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `a switch for another Bot the server refuses goes back and says why, in ${engine}`,
      withPage("setup", async (page, server) => {
        server.writes = deferred();
        server.refuse = REFUSED;
        expect(
          await pressUntil(
            page,
            { switchOf: RESEARCH },
            { switchOf: RESEARCH, checked: false },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: RESEARCH,
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toContain(REFUSED);
      }),
      30_000,
    );

    test(
      `a new key shows on the server's answer, and Revoke says so on its, with the Bot's read still out, in ${engine}`,
      withPage("setup", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Generate key" },
            { button: "Generating…", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(await shows(page, { text: TOKEN, present: true })).toBe(true);
        expect(
          await shows(page, { text: "This Bot has a key", present: true }, 0),
        ).toBe(true);
        // Done, then Revoke key, with every read still held.
        await page.getByRole("button", { name: "Done" }).click();
        server.writes = deferred();
        const revokes = () =>
          server.written.filter((write) =>
            write.includes("revoke-callback-token"),
          );
        /*
         * Revoke key cuts the agent off, so it asks first, as Stripe's Expire key and Slack's Revoke
         * do: the press opens a dialog, sends nothing, and starts on Cancel, so Enter alone can't
         * revoke. Cancel leaves the key as it was.
         */
        await page.getByRole("button", { name: "Revoke key" }).click();
        const asked = page.getByRole("dialog");
        await asked.waitFor();
        // Styled for the dialog's classes too, which weren't on the page when it was first styled.
        await style(page);
        const cancel = asked.getByRole("button", { name: "Cancel" });
        await page.waitForFunction(
          () => document.activeElement?.textContent?.trim() === "Cancel",
        );
        expect(revokes()).toEqual([]);
        await cancel.click();
        await asked.waitFor({ state: "hidden" });
        expect(revokes()).toEqual([]);
        expect(
          await shows(
            page,
            { button: "Revoke key", count: 1, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(
          await shows(page, { text: "This Bot has a key", present: true }, 0),
        ).toBe(true);
        // Asked again, the dialog's own Revoke key (the second on the page) is the revoke.
        await page.getByRole("button", { name: "Revoke key" }).click();
        await asked.getByRole("button", { name: "Revoke key" }).waitFor();
        expect(
          await pressUntil(
            page,
            { button: "Revoke key", nth: 1 },
            { button: "Revoking…", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        expect(revokes()).toHaveLength(1);
        server.writes.release();
        await asked.waitFor({ state: "hidden" });
        // The server's answer says the Bot has no key: Generate key is back, and no Revoke at all.
        expect(
          await shows(page, { button: "Generate key", disabled: false }),
        ).toBe(true);
        expect(await shows(page, { button: "Revoke key", count: 0 }, 0)).toBe(
          true,
        );
        expect(await shows(page, { button: "Revoking…", count: 0 }, 0)).toBe(
          true,
        );
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `a key the server refuses to make says why, with the button back, in ${engine}`,
      withPage("setup", async (page, server) => {
        server.writes = deferred();
        server.refuse = REFUSED;
        await pressUntil(
          page,
          { button: "Generate key" },
          { button: "Generating…", disabled: true },
        );
        server.writes.release();
        expect(
          await shows(page, { button: "Generate key", disabled: false }),
        ).toBe(true);
        expect(await alerts(page)).toContain(REFUSED);
        expect(await shows(page, { text: TOKEN, present: false }, 0)).toBe(
          true,
        );
      }),
      30_000,
    );

    test(
      `Run now says it started on the server's answer, with every routine read still out, in ${engine}`,
      withPage("routine", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: RUN_NOW },
            { text: "Starting…", present: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            text: "Started. The Bot posts in the conversation",
            present: true,
          }),
        ).toBe(true);
        expect(await shows(page, { text: "Run now", present: true }, 0)).toBe(
          true,
        );
      }),
      30_000,
    );

    test(
      `Run now the server refuses says why, with Run now back, in ${engine}`,
      withPage("routine", async (page, server) => {
        server.writes = deferred();
        server.refuse = "That routine is paused.";
        await pressUntil(
          page,
          { button: RUN_NOW },
          { text: "Starting…", present: true },
        );
        server.writes.release();
        expect(await shows(page, { text: "Run now", present: true })).toBe(
          true,
        );
        expect(await alerts(page)).toContain("That routine is paused.");
      }),
      30_000,
    );

    test(
      `Approve new skills automatically dims when pressed and moves on the server's answer, in ${engine}`,
      withPage("skills", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        // Dimmed at once, and where it was until the server saved it.
        expect(
          await pressUntil(
            page,
            { switchOf: AUTO_APPROVE },
            { switchOf: AUTO_APPROVE, checked: false, disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: AUTO_APPROVE,
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(
          await shows(
            page,
            { switchOf: AUTO_APPROVE, checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `Approve new skills automatically the server refuses stays where it was and says why, in ${engine}`,
      withPage("skills", async (page, server) => {
        server.writes = deferred();
        server.refuse = "Only an admin can change who approves.";
        await pressUntil(
          page,
          { switchOf: AUTO_APPROVE },
          { switchOf: AUTO_APPROVE, checked: false, disabled: true },
        );
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: AUTO_APPROVE,
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toContain(
          "Only an admin can change who approves.",
        );
      }),
      30_000,
    );

    test(`Approve new skills automatically pressed twice with the first read back still out ends on the last press, in ${engine}`, async () => {
      const server = new SlowReviewServer();
      const page = await open(server, "skills");
      try {
        server.holdReviews = true;
        // On: saved, and the read after it is still on its way back, saying on.
        expect(
          await pressUntil(
            page,
            { switchOf: AUTO_APPROVE },
            { switchOf: AUTO_APPROVE, checked: true, disabled: false },
          ),
        ).toBeLessThan(Number.POSITIVE_INFINITY);
        // Off again before that read lands.
        expect(
          await pressUntil(
            page,
            { switchOf: AUTO_APPROVE },
            { switchOf: AUTO_APPROVE, checked: false, disabled: false },
          ),
        ).toBeLessThan(Number.POSITIVE_INFINITY);
        expect(server.heldReviews.length).toBeGreaterThan(0);
        // The reads land newest first: the slow first one, saying on, comes back last.
        for (const gate of [...server.heldReviews].reverse()) {
          gate.release();
          await page.waitForTimeout(250);
        }
        await still(page);
        expect(server.saved).toEqual([true, false]);
        expect(server.autoApprove).toBe(false);
        expect(
          await shows(
            page,
            { switchOf: AUTO_APPROVE, checked: false, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(
      `Learn now shows the run the server started on its answer, with the review's read still out, in ${engine}`,
      withPage("skills", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressContaining(page, LEARN_FROM_RECORDINGS, {
            text: "Learning in progress…",
            present: true,
          }),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, { text: "Latest run queued.", present: true }),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `a proposal of yours is published on the server's answer, never before, in ${engine}`,
      withPage("skills", async (page, server) => {
        await openProposal(page, "Weekly report");
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Approve and publish" },
            { button: "Saving…", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        // Not published until the server says so.
        expect(
          await shows(page, { text: "Published.", present: false }, 0),
        ).toBe(true);
        server.writes.release();
        expect(
          await shows(page, {
            text: "Published. Your Bots use it from their next conversation.",
            present: true,
          }),
        ).toBe(true);
      }),
      30_000,
    );

    test(
      `Admin's Learn now says it started on the server's answer, with Learning's reads still out, in ${engine}`,
      withPage("admin", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Learn now" },
            { button: "Starting…", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, { text: "Learning started.", present: true }),
        ).toBe(true);
        expect(
          await shows(page, { button: "Learn now", disabled: false }, 0),
        ).toBe(true);
      }),
      30_000,
    );

    test(
      `Admin's proposal is published on the server's answer, never before, in ${engine}`,
      withPage("admin", async (page, server) => {
        await openProposal(page, "Refund steps");
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Approve and publish" },
            { button: "Saving…", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        expect(
          await shows(page, { text: "Published.", present: false }, 0),
        ).toBe(true);
        server.writes.release();
        expect(
          await shows(page, {
            text: "Published. Bots on this container use it",
            present: true,
          }),
        ).toBe(true);
      }),
      30_000,
    );

    test(
      `Admin's proposal the server refuses stays waiting and says why, in ${engine}`,
      withPage("admin", async (page, server) => {
        await openProposal(page, "Refund steps");
        server.writes = deferred();
        server.refuse = REFUSED;
        await pressUntil(
          page,
          { button: "Approve and publish" },
          { button: "Saving…", disabled: true },
        );
        server.writes.release();
        expect(
          await shows(page, { button: "Approve and publish", disabled: false }),
        ).toBe(true);
        expect(await alerts(page)).toContain(REFUSED);
      }),
      30_000,
    );

    test(
      `Restart and Stop on This computer answer when the desktop app has, not after it measures memory, in ${engine}`,
      withPage("computer", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Restart", nth: 0 },
            { text: "Restarting…", present: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(await shows(page, { text: "Restarting…", present: false })).toBe(
          true,
        );
        // OpenBot's services: Stop says so at once and Stopped on the app's answer.
        server.writes = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Stop", nth: 1 },
            { text: "Stopping…", present: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(await shows(page, { button: "Start", disabled: false })).toBe(
          true,
        );
        expect(
          await shows(page, { text: "Stopping…", present: false }, 0),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `Check for updates says what it found on the desktop app's answer, in ${engine}`,
      withPage("computer", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Check for updates" },
            { button: "Checking…", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            text: "OpenBot 1.2.12 is up to date.",
            present: true,
          }),
        ).toBe(true);
      }),
      30_000,
    );

    test(
      `Check for updates the desktop app refuses says why, with the button back, in ${engine}`,
      withPage("computer", async (page, server) => {
        server.writes = deferred();
        server.desktopRefuse = DESKTOP_REFUSED;
        await pressUntil(
          page,
          { button: "Check for updates" },
          { button: "Checking…", disabled: true },
        );
        server.writes.release();
        expect(
          await shows(page, { button: "Check for updates", disabled: false }),
        ).toBe(true);
        expect(await alerts(page)).toContain(DESKTOP_REFUSED);
      }),
      30_000,
    );

    test(`the update banner closes on the desktop app's answer, with the offer's read still out, in ${engine}`, async () => {
      const server = new Server();
      server.offer = { ...server.offer, version: "1.3.0" };
      const page = await open(server, "computer");
      try {
        await page.getByRole("button", { name: "Dismiss" }).waitFor();
        server.writes = deferred();
        server.reads = deferred();
        await pressUntil(
          page,
          { button: "Dismiss" },
          { button: "Dismiss", disabled: true },
        );
        server.writes.release();
        expect(await shows(page, { button: "Dismiss", count: 0 })).toBe(true);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(
      `an app of yours shows given, dimmed, the moment it is pressed, and only its own row waits, in ${engine}`,
      withPage("access", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { switchOf: GIVE_GMAIL },
          { switchOf: GIVE_GMAIL, checked: true },
        );
        console.log(
          `[${engine}] Your apps switch shown on: ${ms.toFixed(1)} ms`,
        );
        expect(ms).toBeLessThan(AT_ONCE_MS);
        // Never shown given before the server says so: dimmed while it has not answered.
        expect(
          await shows(
            page,
            { switchOf: GIVE_GMAIL, checked: true, disabled: true },
            0,
          ),
        ).toBe(true);
        // Notion's switch is as it was, and can still be pressed.
        expect(
          await shows(
            page,
            { switchOf: GIVE_NOTION, checked: true, disabled: false },
            0,
          ),
        ).toBe(true);
        // Your skills' switches too.
        expect(
          await shows(
            page,
            { switchOf: DIGEST, disabled: false, checked: false },
            0,
          ),
        ).toBe(true);
        server.writes.release();
        server.reads.release();
        server.reads = null;
        expect(
          await shows(page, {
            switchOf: GIVE_GMAIL,
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `an app the server refuses to give goes back and says why, in ${engine}`,
      withPage("access", async (page, server) => {
        server.writes = deferred();
        server.refuse = REFUSED;
        expect(
          await pressUntil(
            page,
            { switchOf: GIVE_GMAIL },
            { switchOf: GIVE_GMAIL, checked: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: GIVE_GMAIL,
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toContain(REFUSED);
      }),
      30_000,
    );

    test(
      `a skill of yours shows on, dimmed, the moment it is pressed, and only its own row waits, in ${engine}`,
      withPage("access", async (page, server) => {
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { switchOf: DIGEST },
            { switchOf: DIGEST, checked: true, disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        expect(
          await shows(
            page,
            { switchOf: TIDES, checked: false, disabled: false },
            0,
          ),
        ).toBe(true);
        expect(
          await shows(
            page,
            { switchOf: GIVE_GMAIL, checked: false, disabled: false },
            0,
          ),
        ).toBe(true);
        server.writes.release();
        server.reads.release();
        server.reads = null;
        expect(
          await shows(page, {
            switchOf: DIGEST,
            checked: true,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `a skill the server refuses to put on the Bot goes back and says why, in ${engine}`,
      withPage("access", async (page, server) => {
        server.writes = deferred();
        server.refuse = REFUSED;
        await pressUntil(
          page,
          { switchOf: DIGEST },
          { switchOf: DIGEST, checked: true },
        );
        server.writes.release();
        expect(
          await shows(page, {
            switchOf: DIGEST,
            checked: false,
            disabled: false,
          }),
        ).toBe(true);
        expect(await alerts(page)).toContain(REFUSED);
      }),
      30_000,
    );

    test(
      `a Bot of yours shows the skill on, dimmed, the moment it is pressed, and only its own button waits, in ${engine}`,
      withPage("skill", async (page, server) => {
        expect(await filled(page, "Planner")).toBe(false);
        expect(await filled(page, "Research")).toBe(true);
        server.writes = deferred();
        server.reads = deferred();
        expect(
          await pressUntil(
            page,
            { button: "Planner" },
            { button: "Planner", disabled: true },
          ),
        ).toBeLessThan(AT_ONCE_MS);
        expect(await filled(page, "Planner")).toBe(true);
        // Every other Bot's button can still be pressed.
        await expectSettled(() =>
          page.getByRole("button", { name: "Writer" }).isDisabled(),
        ).toBe(false);
        await expectSettled(() =>
          page.getByRole("button", { name: "Research" }).isDisabled(),
        ).toBe(false);
        server.writes.release();
        server.reads.release();
        server.reads = null;
        expect(await shows(page, { button: "Planner", disabled: false })).toBe(
          true,
        );
        expect(await filled(page, "Planner")).toBe(true);
        expect(await alerts(page)).toEqual([]);
      }),
      30_000,
    );

    test(
      `a Bot the server refuses the skill goes back and says why, in ${engine}`,
      withPage("skill", async (page, server) => {
        server.writes = deferred();
        server.refuse = REFUSED;
        await pressUntil(
          page,
          { button: "Planner" },
          { button: "Planner", disabled: true },
        );
        server.writes.release();
        expect(await shows(page, { button: "Planner", disabled: false })).toBe(
          true,
        );
        expect(await filled(page, "Planner")).toBe(false);
        expect(await alerts(page)).toContain(REFUSED);
      }),
      30_000,
    );

    test.skipIf(!timings)(
      `timed against a slow server, in ${engine}`,
      async () => {
        const cases: [string, ScreenName, Press | string, Shown][] = [
          [
            "Bot switch off",
            "setup",
            { switchOf: RESEARCH },
            { switchOf: RESEARCH, checked: false },
          ],
          [
            "Bot switch saved (solid)",
            "setup",
            { switchOf: RESEARCH },
            { switchOf: RESEARCH, checked: false, disabled: false },
          ],
          [
            "Generate key: key shown",
            "setup",
            { button: "Generate key" },
            { text: TOKEN, present: true },
          ],
          [
            "Run now: started",
            "routine",
            { button: RUN_NOW },
            {
              text: "Started. The Bot posts in the conversation",
              present: true,
            },
          ],
          [
            "Auto-approve switch saved (solid)",
            "skills",
            { switchOf: AUTO_APPROVE },
            { switchOf: AUTO_APPROVE, checked: true, disabled: false },
          ],
          [
            "Learn now: run shown",
            "skills",
            LEARN_FROM_RECORDINGS,
            { text: "Latest run queued.", present: true },
          ],
          [
            "Admin Learn now: started",
            "admin",
            { button: "Learn now" },
            { text: "Learning started.", present: true },
          ],
          [
            "Your apps switch on",
            "access",
            { switchOf: GIVE_GMAIL },
            { switchOf: GIVE_GMAIL, checked: true },
          ],
          [
            "Your skills switch on",
            "access",
            { switchOf: DIGEST },
            { switchOf: DIGEST, checked: true },
          ],
          [
            "Check for updates: found",
            "computer",
            { button: "Check for updates" },
            { text: "OpenBot 1.2.12 is up to date.", present: true },
          ],
        ];
        for (const [name, screen, press, shown] of cases) {
          const server = new Server();
          const page = await open(server, screen);
          try {
            server.latency = 1_500;
            const ms =
              typeof press === "string"
                ? await pressContaining(page, press, shown, 10_000)
                : await pressUntil(page, press, shown, 10_000);
            console.log(`[timing ${engine}] ${name}: ${ms.toFixed(0)} ms`);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
        {
          // Restart is done when "Restarting…" goes: timed from the press to the first look without it.
          const server = new Server();
          const page = await open(server, "computer");
          try {
            server.latency = 1_500;
            const start = Date.now();
            await pressUntil(
              page,
              { button: "Restart", nth: 0 },
              { text: "Restarting…", present: true },
            );
            await shows(page, { text: "Restarting…", present: false }, 10_000);
            console.log(
              `[timing ${engine}] Restart: done: ${Date.now() - start} ms`,
            );
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
        for (const [name, title, shown] of [
          [
            "Approve own proposal: published",
            "Weekly report",
            "Published. Your Bots use it",
          ],
        ] as const) {
          const server = new Server();
          const page = await open(server, "skills");
          try {
            await openProposal(page, title);
            server.latency = 1_500;
            const ms = await pressUntil(
              page,
              { button: "Approve and publish" },
              { text: shown, present: true },
              10_000,
            );
            console.log(`[timing ${engine}] ${name}: ${ms.toFixed(0)} ms`);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
      },
      240_000,
    );

    for (const theme of THEMES)
      test(`each screen before and after its press, in ${engine}, ${theme}`, async () => {
        const presses: [ScreenName, Press | string][] = [
          ["setup", { switchOf: RESEARCH }],
          ["routine", { button: RUN_NOW }],
          ["skills", { switchOf: AUTO_APPROVE }],
          ["admin", { button: "Learn now" }],
          ["computer", { button: "Check for updates" }],
          ["access", { switchOf: GIVE_GMAIL }],
          ["skill", { button: "Planner" }],
        ];
        for (const [screen, press] of presses) {
          const server = new Server();
          const page = await open(server, screen, theme);
          try {
            // What is pressed, in view: Admin's Learn now sits below the page's first screen.
            if (screen === "admin")
              await page
                .getByRole("button", { name: "Learn now" })
                .scrollIntoViewIfNeeded();
            await shoot(page, `${screen}-before-${engine}-${theme}`);
            server.writes = deferred();
            const anything: Shown = { text: "", present: true };
            if (typeof press === "string")
              await pressContaining(page, press, anything);
            else await pressUntil(page, press, anything);
            await Bun.sleep(150);
            await shoot(page, `${screen}-pending-${engine}-${theme}`);
            server.writes.release();
            server.writes = null;
            await Bun.sleep(400);
            await still(page);
            await shoot(page, `${screen}-after-${engine}-${theme}`);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
      }, 120_000);

    for (const theme of THEMES)
      test.skipIf(!shots)(
        `Revoke key's confirm, asking and refused, in ${engine}, ${theme}`,
        async () => {
          const server = new Server();
          const page = await open(server, "setup", theme);
          try {
            await page.getByRole("button", { name: "Generate key" }).click();
            await page.getByRole("button", { name: "Done" }).click();
            await page.getByRole("button", { name: "Revoke key" }).click();
            const asked = page.getByRole("dialog");
            await asked.waitFor();
            await style(page);
            await shoot(page, `revoke-confirm-asks-${engine}-${theme}`);
            server.refuse = REFUSED;
            await asked.getByRole("button", { name: "Revoke key" }).click();
            await asked.getByRole("alert").waitFor();
            await style(page);
            await shoot(page, `revoke-confirm-refused-${engine}-${theme}`);
          } finally {
            server.releaseAll();
            await page.close();
          }
        },
        60_000,
      );
  }
});
