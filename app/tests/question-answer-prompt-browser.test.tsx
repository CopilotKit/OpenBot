import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import {
  approvalInboxResponse,
  questionDismissalPath,
  questionResponsePath,
} from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A single written question is presented once, in the same box that sends its answer, even when
 * the Bot supplied the question as both a top-level prompt and a questionnaire part.
 *
 * The real conversation is drawn in the app's frame (run-ended-unheard.fixture.tsx), with the app's
 * stylesheet, against a real HTTP server on this machine that answers at the API's and the runtime's
 * addresses, keeping the question until it is answered. The person types and sends with a real
 * keyboard and a real click.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/question-answer-prompt-browser.test.tsx
 *
 * Chromium by default. With OPENBOT_APP_SHOTS=<dir> each step is saved as
 * question-answer-prompt-<waiting|answered>-<engine>-<theme>-<width>.png.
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
const BOT_ID = "general-assistant";
const BOT_NAME = "Chief of Staff";
const CONVERSATION = "launch-conversation";
const THREAD = "launch-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const QUESTION_ID = "q-slack-dms";

const ASKED = "Help me plan a project for our next team kickoff.";
const QUESTION =
  "What project are you planning, and what do you want it to achieve?";
const CHOICE_QUESTION = "How should I share the update with the board?";
const FORMATS = ["One-page brief", "Slide deck", "Spreadsheet"];
const ANSWER = "A new onboarding project to cut setup time for new hires.";
const REPLY = "I'll draft an onboarding plan and a way to measure setup time.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: BOT_NAME,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** The thread as it stands when the conversation opens: the person's request, and the Bot asking. */
const THREAD_ASKED = [
  { id: "person", role: "user", content: ASKED },
  {
    id: "asks",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "ask-call",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: QUESTION }),
        },
      },
    ],
  },
  {
    id: "asked",
    role: "tool",
    toolCallId: "ask-call",
    content:
      "Put to the person in the source conversation; the question is saved awaiting their reply",
  },
];

/** What the server holds: whether the question still waits, the thread, and the answers given. */
type Scene = {
  open: boolean;
  stored: unknown[];
  answers: unknown[];
  choices?: boolean;
};
let scene: Scene = { open: true, stored: THREAD_ASKED, answers: [] };

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frames = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

/** The Bot's turn on the answer: it replies, and the server keeps the reply in the thread. */
function run(input: {
  threadId: string;
  runId: string;
  messages: unknown[];
}): Response {
  const messageId = `reply-${input.runId}`;
  scene.stored = [
    ...input.messages,
    { id: messageId, role: "assistant", content: REPLY },
  ];
  return new Response(
    frames([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: REPLY },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect"))
    return new Response("", {
      headers: { "content-type": "text/event-stream" },
    });
  if (path.endsWith("/run")) return run(await request.json());
  // The answer, as the server takes it: the question closes, and this conversation runs the turn.
  if (path === questionResponsePath(QUESTION_ID)) {
    const body = (await request.json()) as { inConversation?: boolean };
    scene.answers.push(body);
    scene.open = false;
    return json({
      id: QUESTION_ID,
      continueHere: body.inConversation === true,
    });
  }
  if (path === questionDismissalPath(QUESTION_ID)) {
    scene.open = false;
    return new Response(null, { status: 204 });
  }
  const inbox = approvalInboxResponse(path, {
    enabled: true,
    questions: scene.open
      ? [
          {
            id: QUESTION_ID,
            botId: BOT_ID,
            conversationBotId: BOT_ID,
            threadId: THREAD,
            channelId: CONVERSATION,
            question: scene.choices ? CHOICE_QUESTION : QUESTION,
            parts: scene.choices
              ? [
                  {
                    header: "Format",
                    question: CHOICE_QUESTION,
                    options: FORMATS,
                  },
                ]
              : [{ header: "Project", question: QUESTION }],
          },
        ]
      : [],
  });
  if (inbox) return inbox;
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "craig",
        name: "Craig Lee",
        email: "craig.lee@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.7",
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
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "run-ended-unheard.fixture.tsx")],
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
      if (path === "/conversation.js")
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
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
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

/** Styled for everything now on the page, and still. */
async function settle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** What the message box says when empty, read off the page as a person sees it. */
const shown = (page: Page) =>
  page
    .locator('form[data-slot="composer"] [data-slot="composer-input"]')
    .innerText();

describe.skipIf(!asked)("a Bot waiting on one question", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ]) {
        const name = `${engine}-${theme}-${window.width}`;
        test(`asks for the answer in the message box, and the box goes back once it is sent, in ${engine}, ${theme}, ${window.width}px`, async () => {
          scene = { open: true, stored: THREAD_ASKED, answers: [] };
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          try {
            await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
            const card = page.getByRole("region", {
              name: `${BOT_NAME} is waiting on your answer`,
            });
            await card.waitFor({ timeout: 15_000 });
            await page.getByText(ASKED).waitFor({ timeout: 15_000 });
            const composer = page.locator('form[data-slot="composer"]');
            await settle(page);
            await shoot(page, `question-answer-prompt-waiting-${name}`);

            const box = composer.getByRole("textbox", {
              name: "Type your answer",
            });
            await box.waitFor();
            await expectSettled(() =>
              composer.getByRole("textbox").count(),
            ).toBe(1);
            await expectSettled(() =>
              card.getByText(QUESTION, { exact: true }).count(),
            ).toBe(1);
            await expectSettled(() =>
              page.locator('[data-slot="composer-drawer"]').count(),
            ).toBe(0);
            await expectSettled(() =>
              page.locator("[data-notify-prompt]").count(),
            ).toBe(0);
            const send = composer.getByRole("button", { name: "Send answer" });
            await expectSettled(() => send.isDisabled()).toBe(true);
            expect(await shown(page)).toContain("Type your answer…");
            expect(await shown(page)).not.toContain("Ask anything");
            await expectSettled(() =>
              page.getByRole("textbox", { name: "Message" }).count(),
            ).toBe(0);

            // The question reads whole, above the box, with nothing sideways.
            const drawn = await composer.evaluate((form) => {
              const question = form.querySelector("section[aria-label]");
              const editor = form.querySelector('[data-slot="composer-input"]');
              const said = question?.getBoundingClientRect();
              const top = editor?.getBoundingClientRect().top;
              return {
                above: said && top !== undefined ? said.bottom <= top : false,
                inside: said
                  ? said.left >= 0 && said.right <= innerWidth
                  : false,
                sideways: document.documentElement.scrollWidth > innerWidth,
              };
            });
            expect(drawn).toEqual({
              above: true,
              inside: true,
              sideways: false,
            });

            // Sending answers the question.
            await box.click();
            await page.keyboard.type(ANSWER);
            await send.click();
            await page.getByText(REPLY).waitFor({ timeout: 15_000 });
            expect(scene.answers).toEqual([
              { response: ANSWER, inConversation: true },
            ]);

            // The card goes, and the box is a message box again.
            await card.waitFor({ state: "detached", timeout: 15_000 });
            await page
              .getByRole("textbox", { name: "Message" })
              .waitFor({ timeout: 15_000 });
            await page
              .getByRole("button", { name: "Stop the Bot" })
              .waitFor({ state: "detached", timeout: 15_000 });
            expect(await shown(page)).toContain("Ask anything");
            expect(await shown(page)).not.toContain("Type your answer");
            await settle(page);
            await shoot(page, `question-answer-prompt-answered-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);
      }

  for (const engine of engines) {
    for (const [theme, width] of [
      ["dark", 1280],
      ["light", 390],
    ] as const) {
      test(`selects and sends one reply option in ${engine}, ${theme}, ${width}px`, async () => {
        scene = {
          open: true,
          stored: THREAD_ASKED,
          answers: [],
          choices: true,
        };
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width, height: 840 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        try {
          await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
          const drawer = page.locator('[data-slot="composer-drawer"]');
          const slides = drawer.getByRole("radio", { name: /^Slide deck/ });
          await slides.click();
          await settle(page);
          await shoot(page, `question-options-${engine}-${theme}-${width}`);
          await expectSettled(() => slides.isChecked()).toBe(true);
          await expectSettled(() =>
            drawer.getByRole("radio", { checked: true }).count(),
          ).toBe(1);
          await expectSettled(() =>
            drawer.getByText(CHOICE_QUESTION, { exact: true }).count(),
          ).toBe(1);
          const composer = page.locator('form[data-slot="composer"]');
          const drawerBox = await drawer.boundingBox();
          const composerBox = await composer.boundingBox();
          expect(
            drawerBox &&
              composerBox &&
              drawerBox.y + drawerBox.height <= composerBox.y,
          ).toBe(true);
          const send = drawer.getByRole("button", { name: "Send answer" });
          // Pressing the button must not require scrolling the question or the page.
          expect(
            await send.evaluate((button) => {
              const bounds = button.getBoundingClientRect();
              return (
                document.elementFromPoint(
                  bounds.x + bounds.width / 2,
                  bounds.bottom - 2,
                ) === button
              );
            }),
          ).toBe(true);
          await send.click();
          await drawer.waitFor({ state: "detached" });
          expect(scene.answers).toEqual([
            { response: "Format: Slide deck", inConversation: true },
          ]);
        } finally {
          await page.close();
        }
      }, 90_000);
    }

    test(`dismisses the question without sending and keeps the draft in ${engine}`, async () => {
      scene = { open: true, stored: THREAD_ASKED, answers: [] };
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage();
      try {
        await page.goto(`${origin}/channel/${CONVERSATION}`);
        const box = page.getByRole("textbox", { name: "Type your answer" });
        await box.click();
        await page.keyboard.type("Let's start with something else.");
        await page.getByRole("button", { name: "Dismiss question" }).click();
        const message = page.getByRole("textbox", { name: "Message" });
        await message.waitFor();
        await expectSettled(() => message.textContent()).toBe(
          "Let's start with something else.",
        );
        expect(scene.open).toBe(false);
        expect(scene.answers).toEqual([]);
        expect(scene.stored).toEqual(THREAD_ASKED);
        await page.getByRole("button", { name: "Send message" }).click();
        await page.getByText(REPLY).waitFor();
        expect(scene.answers).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);
  }
});
