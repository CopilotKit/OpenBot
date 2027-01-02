import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";
import {
  apiRequest,
  apiTask,
  type Scene,
  startingRequests,
  TASK,
} from "./same-job.data";

setDefaultTimeout(30_000);

/**
 * SAME TASK OR A NEW ONE, AS THE MAIN CHAT DRAWS IT (Mike's R26-R36, R14).
 *
 * The person's words met tasks already under way. Drawn in a real browser from the real transcript,
 * the Bot's tool renderers, the decision dock and the app's stylesheet, in the new design, against an
 * API this test answers:
 *
 * - "Which task?" (`ask_which_job`): the Bot asks, quoting the person's words, with each task's row;
 *   nothing changes until they choose. With the dock in charge the choice is made there, once, by the
 *   label exactly as offered; with no dock, on the card. Cancel puts the question down and the words
 *   back in the message box. What came of each (sent, stopped, moved on, cancelled) is read from the
 *   request's record, so a reload draws the same.
 * - A task the same message had already started, and a new one that checks an earlier one again.
 * - A correction passed on to a running task: when it reads it, the question it waits on (still open,
 *   one press away in the dock), the approvals the change withdrew, a retry that sent nothing twice.
 * - A correction typed before the server confirmed the message it corrects: linked to it, and not
 *   confirmed yet.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/same-job-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each scene is saved as same-job-<scene>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const ME = "/api/v2/organizations/default/people/me";
const TASK_READ = /^\/api\/v2\/organizations\/[^/]+\/tasks\/([^/]+)$/;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "same-job.fixture.tsx")],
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

let browser: Browser;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

type Server = {
  answers: { id: string; response: unknown }[];
  dismissed: string[];
};

async function open(
  scene: Scene,
  { theme = "light", width = 1440, dock = true } = {} as {
    theme?: Theme;
    width?: number;
    dock?: boolean;
  },
) {
  const page = await browser.newPage({
    viewport: { width, height: 1400 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  // What waits on the person is the scene's own: the ask, or the approval a task waits on.
  const held = new Map(
    startingRequests()
      .filter((request) =>
        request.state !== "open"
          ? true
          : scene === "followed"
            ? request.id === "a-send"
            : scene === "ask" && request.id === "q-open",
      )
      .map((request) => [request.id as string, request]),
  );
  const server: Server = { answers: [], dismissed: [] };
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/same-job.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === `${ME}/requests` && method === "GET") {
      const closed = url.searchParams.get("state") === "closed";
      const requests = [...held.values()].filter((request) =>
        closed ? request.state !== "open" : request.state === "open",
      );
      return route.fulfill({
        json: {
          requests,
          counts: { open: closed ? 0 : requests.length, later: 0 },
          nextCursor: null,
        },
      });
    }
    const answer = new RegExp(`^${ME}/requests/([^/]+)/answer$`).exec(path);
    if (answer?.[1] && method === "POST") {
      const body = route.request().postDataJSON() as { response?: unknown };
      server.answers.push({ id: answer[1], response: body.response });
      const answered = apiRequest(answer[1], {
        ...held.get(answer[1]),
        state: "answered",
        version: 2,
        receipt: {
          closedAt: new Date().toISOString(),
          answeredBy: "sam",
          via: null,
          version: 1,
          answer: { response: body.response },
          reason: null,
          outcome: "done",
          message: null,
        },
      });
      held.set(answer[1], answered);
      return route.fulfill({ json: answered });
    }
    const one = new RegExp(`^${ME}/requests/([^/]+)$`).exec(path);
    if (one?.[1] && method === "GET") {
      const request = held.get(one[1]);
      return request
        ? route.fulfill({ json: request })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    const dismiss = new RegExp(`^${ME}/questions/([^/]+)/dismiss$`).exec(path);
    if (dismiss?.[1] && method === "POST") {
      server.dismissed.push(dismiss[1]);
      const request = held.get(dismiss[1]);
      if (request)
        held.set(
          dismiss[1],
          apiRequest(dismiss[1], {
            ...request,
            state: "withdrawn",
            version: 2,
            receipt: {
              closedAt: new Date().toISOString(),
              answeredBy: null,
              via: null,
              version: null,
              reason: "dismissed",
              outcome: "unknown",
              message: null,
            },
          }),
        );
      return route.fulfill({ json: {} });
    }
    const task = TASK_READ.exec(path);
    if (task?.[1] && method === "GET")
      return route.fulfill({ json: { task: apiTask(task[1]) } });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" data-redesign style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/same-job.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?scene=${scene}${dock ? "" : "&dock=off"}`);
  await page.locator("[data-slot=conversation]").waitFor({ timeout: 15_000 });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  return { page, server };
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/** Each "Which task?" card, as the page draws it. */
const cards = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-slot=which-job]")].map((card) => ({
      state: card.getAttribute("data-state"),
      action: card.getAttribute("data-action"),
      tasks: card.querySelectorAll("[data-slot=which-job-tasks] li").length,
      quoted: card.querySelector("blockquote")?.textContent ?? null,
      said: card.querySelector("[role=status]") !== null,
      inside: (() => {
        const box = card.getBoundingClientRect();
        return box.left >= -0.5 && box.right <= innerWidth + 0.5;
      })(),
    })),
  );

describe.skipIf(!asked)("which task the person meant", () => {
  for (const theme of THEMES)
    for (const width of WIDTHS)
      test(`is asked in the chat and chosen in the dock, in ${theme}, at ${width}px`, async () => {
        const { page, server } = await open("ask", { theme, width });
        try {
          const card = page.locator("[data-slot=which-job][data-state=open]");
          await card.waitFor({ timeout: 15_000 });
          expect(await cards(page)).toEqual([
            {
              state: "open",
              action: "pass_on",
              tasks: 2,
              quoted: "Include draft PRs too",
              said: false,
              inside: true,
            },
          ]);
          // The dock is in charge: the card brings it forward rather than offering the choice twice.
          await expectSettled(() =>
            card.getByRole("button").allTextContents(),
          ).toContain("Choose a task");
          const dock = page.getByRole("region", { name: "Pending requests" });
          await dock.waitFor();
          // The dock quotes the words, offers each task by its label, and Cancel.
          await dock.locator(".rd-words blockquote").waitFor();
          await dock
            .getByRole("button", { name: TASK.signup.title, exact: true })
            .waitFor();
          // The phone can show a pencil by itself for Write a reply. Cancel has no such icon.
          await dock.getByRole("button", { name: "Cancel" }).waitFor();
          await dock.getByText("Cancel", { exact: true }).waitFor();
          await shoot(page, `same-job-ask-${theme}-${width}`);

          // Chosen in the dock: the answer is the label exactly as offered, and the card says so.
          await card.getByRole("button", { name: "Choose a task" }).click();
          await dock
            .getByRole("button", { name: TASK.billing.title, exact: true })
            .click();
          await page
            .locator("[data-slot=which-job][data-state=answered]")
            .waitFor();
          expect(server.answers).toEqual([
            { id: "q-open", response: TASK.billing.title },
          ]);
          expect(await cards(page)).toEqual([
            {
              state: "answered",
              action: "pass_on",
              tasks: 1,
              quoted: "Include draft PRs too",
              said: true,
              inside: true,
            },
          ]);
          await shoot(page, `same-job-answered-${theme}-${width}`);
        } finally {
          await page.close();
        }
      }, 120_000);

  for (const width of WIDTHS)
    test(`Cancel in the dock puts the words back in the message box, and sends nothing at ${width}px`, async () => {
      const { page, server } = await open("ask", { width });
      try {
        const dock = page.getByRole("region", { name: "Pending requests" });
        await dock.getByRole("button", { name: "Cancel" }).click();
        await page
          .locator("[data-slot=which-job][data-state=dismissed]")
          .waitFor();
        expect(server.dismissed).toEqual(["q-open"]);
        expect(server.answers).toEqual([]);
        // The conversation's saved draft holds the words, for its box to open with.
        const kept = await page.evaluate(() =>
          Object.keys(localStorage)
            .filter((key) =>
              key.includes(encodeURIComponent("conversation:c-main")),
            )
            .map((key) => localStorage.getItem(key) ?? ""),
        );
        expect(
          kept.some((draft) => draft.includes("Include draft PRs too")),
        ).toBe(true);
        await shoot(page, `same-job-cancelled-light-${width}`);
      } finally {
        await page.close();
      }
    }, 120_000);

  for (const theme of THEMES)
    for (const width of WIDTHS)
      test(`is chosen on the card itself where no dock is in charge, in ${theme}, at ${width}px`, async () => {
        const { page, server } = await open("ask", {
          theme,
          width,
          dock: false,
        });
        try {
          const choices = page.getByRole("group", {
            name: "Which review is this for?",
          });
          await choices.waitFor({ timeout: 15_000 });
          await expectSettled(() =>
            choices.getByRole("button").allTextContents(),
          ).toEqual([TASK.signup.title, TASK.billing.title, "Cancel"]);
          await shoot(page, `same-job-card-choices-${theme}-${width}`);
          await choices
            .getByRole("button", { name: TASK.signup.title })
            .click();
          await page
            .locator("[data-slot=which-job][data-state=answered]")
            .waitFor();
          expect(server.answers).toEqual([
            { id: "q-open", response: TASK.signup.title },
          ]);
        } finally {
          await page.close();
        }
      }, 120_000);

  for (const theme of THEMES)
    for (const width of WIDTHS)
      test(`says what came of each ask when opened again, in ${theme}, at ${width}px`, async () => {
        const { page } = await open("closed", { theme, width });
        try {
          await expectSettled(async () =>
            (await cards(page)).map((card) => card.state),
          ).toEqual(["answered", "answered", "moved_on", "dismissed"]);
          const drawn = await cards(page);
          expect(drawn.map((card) => card.action)).toEqual([
            "pass_on",
            "stop",
            "pass_on",
            "pass_on",
          ]);
          expect(drawn.every((card) => card.said && card.inside)).toBe(true);
          // Sent and stopped show the one task chosen; the others show none.
          expect(drawn.map((card) => card.tasks)).toEqual([1, 1, 0, 0]);
          await shoot(page, `same-job-closed-${theme}-${width}`);
        } finally {
          await page.close();
        }
      }, 120_000);
});

describe.skipIf(!asked)("a task started, checked again, or told more", () => {
  for (const theme of THEMES)
    for (const width of WIDTHS)
      test(`says what each call did to the task, in ${theme}, at ${width}px`, async () => {
        const { page } = await open("started", { theme, width });
        try {
          await page.locator("[data-slot=hand-already-started]").waitFor();
          const follows = page.locator("[data-slot=hand-follows]");
          await expectSettled(() =>
            follows.getByRole("link").getAttribute("href"),
          ).toBe(`/channel/${TASK.billing.channelId}`);
          await shoot(page, `same-job-started-${theme}-${width}`);
        } finally {
          await page.close();
        }
        const followed = await open("followed", { theme, width });
        try {
          const page = followed.page;
          await page.locator("[data-slot=follow-up-after-answer]").waitFor();
          const slots = await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                "[data-slot=follow-up-notes] > [data-slot]",
              ),
            ].map((note) => note.getAttribute("data-slot")),
          );
          expect(slots).toEqual([
            "follow-up-next-step",
            "follow-up-after-answer",
            "follow-up-withdrawn",
            "follow-up-new-turn",
            "follow-up-already-sent",
          ]);
          // The question it waits on stays open, one press away in the dock.
          const answerIt = page
            .locator("[data-slot=follow-up-after-answer]")
            .getByRole("button", { name: "Answer it" });
          await answerIt.waitFor();
          await shoot(page, `same-job-followed-${theme}-${width}`);
          await answerIt.click();
          await expectSettled(() =>
            page.evaluate(() => document.activeElement?.id ?? ""),
          ).toBe("request-title-a-send");
        } finally {
          await followed.page.close();
        }
      }, 120_000);
});

/*
 * MORE FOR A TASK THAT FINISHED IS THAT TASK'S NEXT RUN (Mike's R04). Seen on staging: a follow-up on a
 * finished draft task drew a new task's card ("Checks again:") under the refused call's "Nothing passed
 * on". The server now passes it on to the finished task itself; the chat draws that task's own rows,
 * both leading to its thread, with no new task and no refused line, on first draw and after a reload.
 */
describe.skipIf(!asked)("more for a task that had finished", () => {
  /** Each row the page draws, where it leads, and any line a new task or a refusal would draw. */
  const drawnRows = (page: Page) =>
    page.evaluate(() => ({
      to: [
        ...document.querySelectorAll(
          "[data-slot=hand-row] a[data-slot=hand-row-link]",
        ),
      ].map((link) => link.getAttribute("href")),
      checksAgain: document.querySelectorAll("[data-slot=hand-follows]")
        .length,
      startedItsNextTurn: document.querySelectorAll(
        "[data-slot=follow-up-new-turn]",
      ).length,
      // The refused call's line: the words are what's under test, the contradiction seen on staging.
      nothingPassedOn:
        document.body.textContent?.includes("Nothing passed on") ?? false,
    }));
  const SAME_TASK = {
    to: [
      `/channel/${TASK.signup.channelId}`,
      `/channel/${TASK.signup.channelId}`,
    ],
    checksAgain: 0,
    startedItsNextTurn: 1,
    nothingPassedOn: false,
  };
  for (const theme of THEMES)
    for (const width of WIDTHS)
      test(`draws that task's own card at work again, with no new task, in ${theme}, at ${width}px, and the same after a reload`, async () => {
        const { page } = await open("finished", { theme, width });
        try {
          await page.locator("[data-slot=follow-up-new-turn]").waitFor();
          await expectSettled(() => drawnRows(page)).toEqual(SAME_TASK);
          await shoot(page, `same-job-finished-${theme}-${width}`);
          await page.reload();
          await page.locator("[data-slot=follow-up-new-turn]").waitFor();
          await expectSettled(() => drawnRows(page)).toEqual(SAME_TASK);
        } finally {
          await page.close();
        }
      }, 120_000);
});

describe.skipIf(!asked)(
  "a correction sent before the first message is confirmed",
  () => {
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`is linked to it and not confirmed yet, in ${theme}, at ${width}px`, async () => {
          const { page } = await open("correction", { theme, width });
          try {
            const to = page.locator("[data-slot=correction-to]");
            await to.waitFor({ timeout: 15_000 });
            await to
              .getByRole("button", { name: "Summarise the signup review" })
              .waitFor();
            await page.locator("[data-slot=correction-note]").waitFor();
            await shoot(page, `same-job-correction-${theme}-${width}`);
          } finally {
            await page.close();
          }
        }, 120_000);
  },
);
