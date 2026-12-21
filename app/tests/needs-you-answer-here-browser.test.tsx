import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { TaskListEntry, TaskListPage } from "@/lib/api/generated/model";
import { personBody } from "./accounts-api";
import {
  approvalDecisionPath,
  approvalInboxResponse,
  approvalWriteResponse,
  questionResponsePath,
  type TestInbox,
} from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { expectSettled } from "../../tests/support/settled-read";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * EVERYTHING WAITING ON THE PERSON IN NEEDS YOU HAS AN ANSWER.
 *
 * Found from a person's report (21 Dec 2026): Needs you listed two approvals, "commit multiple files
 * on GitHub", from their Play Store Manager Bot, with no Review, no Allow, nothing to press: "there's
 * nothing i can do about it". The Bot asked in a run with no conversation of theirs to open (the run
 * of work another Bot handed it, its own thread in a group conversation, a look nobody watched), so
 * the server lists the approval with no conversation, and the row drew no answer at all.
 *
 * As the leaders answer a waiting approval where it is listed (Cursor's Accept / Reject, OpenBot
 * Mobile's Allow / Deny) or open the run it stopped (Claude's and ChatGPT's scheduled tasks), each row
 * here is answered on the spot: Review opens what the approval would do and its answers, Answer opens
 * the box for a question, and a stalled hand-off opens its Bot's Activity. And every row waiting on
 * the person, whatever it came from, has something to press.
 *
 * The real sidebar and Needs you sheet (needs-you-review.fixture.tsx), against a real HTTP server on
 * this machine that answers at the API's addresses and takes the answers.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/needs-you-answer-here-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as needs-you-answer-here-<step>-<engine>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";
const PLAY = "play-store-manager";
const CHIEF = "chief-of-staff";
const BOT_PATH = `${ORGANIZATION}/bots/${PLAY}`;

const BOT = {
  ...getGetBotResponseMock().bot,
  id: PLAY,
  name: "Play Store Manager",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const RAISED = "2026-12-21T08:00:00.000Z";
const HOLDER = {
  id: PLAY,
  name: "Play Store Manager",
  avatarSeed: null,
  role: "holder" as const,
};

function entry(given: Partial<TaskListEntry> & { id: string }): TaskListEntry {
  return {
    kind: "approval",
    sourceId: given.id,
    state: "needs_you",
    speed: "now",
    rank: 1,
    title: given.id,
    detail: null,
    ask: "approval",
    bots: [HOLDER],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: RAISED,
    updatedAt: RAISED,
    doneAt: null,
    ...given,
  };
}

/** What the person saw: two approvals from runs with no conversation of theirs. */
const COMMIT = entry({
  id: "approval:commit-1",
  sourceId: "commit-1",
  title: "commit multiple files on GitHub",
  detail: "Changing things in an app asks you first.",
});
const COMMIT_AGAIN = entry({
  id: "approval:commit-2",
  sourceId: "commit-2",
  title: "commit multiple files on GitHub",
  detail: "Changing things in an app asks you first.",
});
/** And every other kind that can wait with nowhere to open. */
const QUESTION = entry({
  id: "question:branch",
  kind: "question",
  sourceId: "branch",
  title: "Which branch should the listing go on?",
  ask: "question",
});
const STALLED = entry({
  id: "handoff:listing",
  kind: "handoff",
  sourceId: "listing",
  title: "Update the store listing",
  ask: "retry",
  speed: "today",
  bots: [
    HOLDER,
    { id: CHIEF, name: "Chief of Staff", avatarSeed: null, role: "origin" },
  ],
});
const ENTRIES = [COMMIT, COMMIT_AGAIN, QUESTION, STALLED].map((one, at) => ({
  ...one,
  rank: at + 1,
}));

const commit = (id: string, file: string) => ({
  id,
  status: "pending",
  createdAt: RAISED,
  action: {
    botId: PLAY,
    toolRef: "composio-github/GITHUB_COMMIT_MULTIPLE_FILES",
    effect: "write",
    scope: "composio-github",
    // The run of work another Bot handed it: a thread of its own, no conversation of the person's.
    threadId: `handed-run-${id}`,
    toolCallId: `call-${id}`,
    args: {
      repo: "play-store-listing",
      branch: "main",
      message: `Update ${file}`,
    },
    target: {},
    policy: {
      behaviour: "ask",
      source: "default",
      reason: "Changing things in an app asks you first.",
    },
  },
});

/** What the server holds: what waits, and what it was sent. */
let waiting: string[] = [];
let sent: string[] = [];

function inbox(): TestInbox {
  return {
    enabled: true,
    requests: [
      commit("commit-1", "the release notes"),
      commit("commit-2", "the screenshots"),
    ].filter((one) => waiting.includes(`approval:${one.id}`)),
    questions: waiting.includes(QUESTION.id)
      ? [
          {
            id: "branch",
            botId: PLAY,
            threadId: "handed-run-branch",
            question: QUESTION.title,
          },
        ]
      : [],
  };
}

function list(): TaskListPage {
  const entries = ENTRIES.filter((one) => waiting.includes(one.id));
  return {
    entries,
    counts: {
      needsYou: entries.length,
      beingHandled: 0,
      done: 0,
      now: entries.filter((one) => one.speed === "now").length,
    },
    nextCursor: null,
  };
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** What the server answers at the API's addresses, and what it does with an answer. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (request.method !== "GET") {
    const body = await request.clone().text();
    sent.push(`${path} ${body}`);
    const written = approvalWriteResponse(
      request,
      { method: request.method, body },
      inbox(),
    );
    // Answered, it no longer waits.
    const decided = /\/approvals\/([^/]+)\/decide$/.exec(path)?.[1];
    if (decided) waiting = waiting.filter((id) => id !== `approval:${decided}`);
    if (/\/questions\/branch\//.test(path))
      waiting = waiting.filter((id) => id !== QUESTION.id);
    if (written) return written;
  }
  const approvals = approvalInboxResponse(path, inbox());
  if (approvals) return approvals;
  if (path === `${ORGANIZATION}/people/me/task-list`) return json(list());
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [PLAY]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "mark",
        name: "Mark Ellis",
        email: "mark.ellis@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.3.1",
    });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "needs-you-review.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let server: Server<undefined> | undefined;
let origin = "";

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/needs-you-review.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/needs-you-review.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
}

/**
 * Lays the page out as the app does, then takes a picture when asked for one.
 * Always styled, pictures or not: an unstyled sheet sits under its own modal
 * backdrop, which takes every click, where a person's styled sheet sits above it.
 */
async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `needs-you-answer-here-${name}.png`),
  });
}

/** The Needs you sheet. */
const sheet = (page: Page) => page.getByRole("dialog", { name: /Needs you/ });

/** The ids of rows waiting on the person with nothing in them to press. */
function deadRows(page: Page) {
  return page
    .locator("[data-needs-you-panel] [data-slot=task-list-entry]")
    .evaluateAll((rows) =>
      rows
        .filter(
          (row) =>
            row.getAttribute("data-entry-state") === "needs_you" &&
            row.querySelector("a[href], button") === null,
        )
        .map((row) => row.getAttribute("data-entry")),
    );
}

describe.skipIf(!asked)("Everything in Needs you has an answer", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const) {
      const shot = (step: string) => `${step}-${engine}-${theme}`;

      test(`an approval, a question and a stalled hand-off with no conversation are answered on their rows, in ${engine}, ${theme}`, async () => {
        waiting = ENTRIES.map((one) => one.id);
        sent = [];
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        try {
          await page.goto(`${origin}/?theme=${theme}`);
          await page.locator("[data-page=home]").waitFor({ timeout: 20_000 });
          await page.getByRole("button", { name: /^Needs you/ }).click();
          await sheet(page).getByText(QUESTION.title).waitFor();
          await shoot(page, shot("1-open"));

          // Every row waiting on the person has something to press.
          await sheet(page)
            .getByRole("button", { name: `Answer: ${QUESTION.title}` })
            .waitFor();
          await expectSettled(() => deadRows(page)).toEqual([]);

          // The stalled hand-off opens its Bot's Activity, where it is picked up.
          const open = sheet(page).getByRole("button", {
            name: `Open: ${STALLED.title}`,
          });
          await expectSettled(() => open.getAttribute("href")).toBe(
            `/bots/${CHIEF}/activity`,
          );

          // The approval: Review opens what it would do, whole, and its answers, under the row.
          const reviews = sheet(page).getByRole("button", {
            name: `Review: ${COMMIT.title}`,
          });
          await expectSettled(() => reviews.count()).toBe(2);
          const review = reviews.first();
          await review.click();
          await expectSettled(() => review.getAttribute("aria-expanded")).toBe(
            "true",
          );
          const panel = page.locator(
            `[id="${await review.getAttribute("aria-controls")}"]`,
          );
          await panel.getByLabel("What it would send").waitFor();
          await shoot(page, shot("2-review"));
          // Found by the answer it sends (`data-decision`), never by its words.
          await panel.locator("button[data-decision=allow_once]").click();
          await page.waitForFunction(
            () =>
              document.querySelectorAll(
                "[data-needs-you-panel] [data-entry^='approval:']",
              ).length === 1,
          );
          expect(sent).toContain(
            `${approvalDecisionPath("commit-1")} ${JSON.stringify({ decision: "allow_once" })}`,
          );
          // Answered in the sheet, the sheet stays open on what is left.
          await expectSettled(() => sheet(page).isVisible()).toBe(true);

          // The question: Answer opens the box, and the answer reaches the server.
          await sheet(page)
            .getByRole("button", { name: `Answer: ${QUESTION.title}` })
            .click();
          const dialog = page.getByRole("dialog", { name: QUESTION.title });
          await dialog
            .getByRole("textbox", { name: "Your answer" })
            .fill("main, please");
          await shoot(page, shot("3-answer"));
          await dialog.getByRole("button", { name: "Send answer" }).click();
          await dialog.waitFor({ state: "hidden" });
          expect(
            sent.some((one) => one.startsWith(questionResponsePath("branch"))),
          ).toBe(true);
          await page.waitForFunction(
            () =>
              document.querySelectorAll(
                "[data-needs-you-panel] [data-entry^='question:']",
              ).length === 0,
          );
          await shoot(page, shot("4-answered"));
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`a link to an approval with no conversation (a morning brief's) opens All tasks on it, ready to answer, in ${engine}, ${theme}`, async () => {
        waiting = ENTRIES.map((one) => one.id);
        sent = [];
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        try {
          await page.goto(
            `${origin}/chief-of-staff/tasks?entry=${encodeURIComponent(COMMIT_AGAIN.id)}&theme=${theme}`,
          );
          const row = page.locator(`[data-entry="${COMMIT_AGAIN.id}"]`);
          const review = row.getByRole("button", {
            name: `Review: ${COMMIT_AGAIN.title}`,
          });
          await review.waitFor({ timeout: 20_000 });
          await expectSettled(() => review.getAttribute("aria-expanded")).toBe(
            "true",
          );
          await row.getByLabel("What it would send").waitFor();
          await shoot(page, shot("5-all-tasks"));
          await row.locator("button[data-decision=deny]").click();
          await row.waitFor({ state: "detached" });
          expect(sent).toContain(
            `${approvalDecisionPath("commit-2")} ${JSON.stringify({ decision: "deny" })}`,
          );
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});
