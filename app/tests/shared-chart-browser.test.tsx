import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { test } from "./renderer-crash";
import {
  CHART_ARGS,
  CHART_CALL,
  CHART_DRAWN,
} from "./shared-chart-browser.data";

/**
 * A BOT'S CHART IN A SHARED CONVERSATION AND A GROUP, IN A REAL BROWSER, AS A CONVERSATION OF ONE
 * DRAWS IT. Found on OpenBot Desktop, 16 Dec 2026: asked for "a pretty chart" in a shared
 * conversation, the Bot's line read "Used 1 tool" and its words, and no chart, for the person who
 * asked and for everyone else. In Chromium and WebKit, at a phone's width and a desktop's, light and
 * dark: the saved line (what anyone reads after a reload) draws the chart with a bar for each point,
 * for the person who asked and for someone who didn't, in a group too; and a line still running draws
 * it live as its call's arguments arrive. A conversation of one is drawn beside them, the look they
 * match.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/shared-chart-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each view is saved there.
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
const ORIGIN = "http://openbot.test";
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;
const CHANNEL = "shared-chart";

const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const SAM = {
  userId: "sam",
  email: "sam@example.test",
  name: "Sam",
  creator: false,
};
type Person = typeof PRIYA;
type Line = GroupFixture["messages"][number];
const asking: Line = {
  id: "m1",
  ownerUserId: SAM.userId,
  agentId: null,
  text: "@Ada can you show me a pretty chart",
  status: "completed",
  createdAt: "2026-12-16T10:00:00.000Z",
};
const botLine = (over: Partial<Line> = {}): Line => ({
  id: "m1:ada",
  ownerUserId: SAM.userId,
  askedBy: SAM.userId,
  agentId: "ada",
  text: "Here's a sample chart.",
  status: "completed",
  createdAt: "2026-12-16T10:00:01.000Z",
  steps: [
    {
      name: "showBarChart",
      id: CHART_CALL,
      arguments: CHART_ARGS,
      result: CHART_DRAWN,
    },
  ],
  ...over,
});
const groupOf = (line: Line): GroupFixture => ({
  bots: [{ id: "ada", name: "Ada" }],
  people: [PRIYA, SAM],
  messages: [asking, line],
});

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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

/** The app's stylesheet, built for the classes these files name, as the app's build builds it. */
async function stylesheet(): Promise<string> {
  const classes = [
    "src/components/channels/group-chat.tsx",
    "src/components/channels/chat-transcript.tsx",
    "src/components/channels/tool-activity.tsx",
    "src/components/channels/tool-line.tsx",
    "src/components/channels/turn-steps.tsx",
    "src/components/channels/conversation-columns.tsx",
    "src/components/gallery/charts.tsx",
    "src/components/gallery/frame.tsx",
    "src/components/ui/message.tsx",
    "src/components/ui/bubble.tsx",
    "src/components/ui/message-scroller.tsx",
    "tests/shared-chart-browser.fixture.tsx",
  ]
    .filter((file) => existsSync(join(APP, file)))
    .flatMap((file) =>
      readFileSync(join(APP, file), "utf8").split(/[\s"'`{}]+/),
    );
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "shared-chart-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    external: ["maplibre-gl"],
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

/** What OpenBot answers this read with, as the app's other tests answer it, or undefined. */
async function answer(
  url: URL,
  method: string,
  me: Person,
  group: GroupFixture,
): Promise<Response | undefined> {
  const init = { method };
  if (url.pathname === conversationPath(CHANNEL, "/join-tokens"))
    return Response.json(
      {
        joinToken: "token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        threadId: "t-ada",
        runId: null,
        realtime: {
          clientUrl: "/api/intelligence/client",
          topic: "thread:t-ada",
        },
      },
      { status: 201 },
    );
  if (url.pathname === ME_PATH)
    return meResponse({
      user: { id: me.userId, role: "user", email: me.email },
    });
  if (url.pathname.endsWith("/info"))
    return Response.json({
      version: "fixture",
      agents: {},
      mode: "sse",
      telemetryDisabled: true,
    });
  const bots = answerBotsList(url, init, {
    visible: [{ id: "ada", name: "Ada", avatarSeed: "ada" }],
  });
  if (bots) return bots;
  const read = answerGroupRead(url.href, init, CHANNEL, group);
  if (read) return read;
  return approvalInboxResponse(url.pathname, {
    enabled: true,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
}

const browsers = new Map<string, Browser>();
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  [script, css] = await Promise.all([bundle(), stylesheet()]);
  if (shots) mkdirSync(shots, { recursive: true });
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type View = {
  engine: string;
  theme: (typeof THEMES)[number];
  width: number;
  screen: "one" | "shared" | "group";
  me?: Person;
  /** The line as the server holds it; changed by the test to play the turn ending. */
  line?: { now: Line };
};

async function open(view: View): Promise<Page> {
  const browser = browsers.get(view.engine);
  if (!browser) throw new Error(`no ${view.engine}`);
  const page = await browser.newPage({
    viewport: { width: view.width, height: 900 },
    colorScheme: view.theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/chart.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname.startsWith("/api/")) {
      const answered = view.line
        ? await answer(
            url,
            route.request().method(),
            view.me ?? PRIYA,
            groupOf(view.line.now),
          )
        : undefined;
      if (!answered)
        return route.fulfill({ status: 404, json: { detail: "Not found." } });
      return route.fulfill({
        status: answered.status,
        contentType: answered.headers.get("content-type") ?? "application/json",
        body: await answered.text(),
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${view.theme}" style="color-scheme: ${view.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/chart.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?screen=${view.screen}`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** The chart, drawn: its title, and every bar with a height. */
async function drawnChart(page: Page) {
  const figure = page.locator("figure[data-slot=gallery-frame]");
  await figure.waitFor({ timeout: 15_000 });
  const title = await figure.locator("figcaption").textContent();
  expect(title).toContain("Sales by region");
  await page.waitForFunction(
    () => {
      const bars = [...document.querySelectorAll("figure [data-bar]")];
      return (
        bars.length === 4 &&
        bars.every((bar) => bar.getBoundingClientRect().height > 0)
      );
    },
    undefined,
    { timeout: 15_000 },
  );
  // On screen whole, not cut off by the column at a phone's width.
  const box = await figure.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(box?.width ?? 0).toBeGreaterThan(200);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  return figure;
}

async function shot(page: Page, name: string) {
  if (!shots) return;
  // Taken once a frame has been drawn after what the test waited for, so the view is the one on screen.
  await page.evaluate(
    () =>
      new Promise((drawn) =>
        requestAnimationFrame(() => requestAnimationFrame(drawn)),
      ),
  );
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/*
 * Every theme at every width when the views are saved to be looked at; otherwise, as CI runs it, a
 * desktop in light and a phone in dark, which hold the chart to both widths and both themes.
 */
const LOOKS: readonly (readonly [(typeof THEMES)[number], number])[] = shots
  ? THEMES.flatMap((theme) => WIDTHS.map((width) => [theme, width] as const))
  : [
      ["light", 1440],
      ["dark", 390],
    ];

describe.skipIf(!asked)("A Bot's chart in a shared conversation", () => {
  for (const engine of engines)
    for (const [theme, width] of LOOKS) {
      const at = `${engine}-${theme}-${width}`;

      test(`a conversation of one draws it, in ${at}`, async () => {
        const page = await open({ engine, theme, width, screen: "one" });
        try {
          await drawnChart(page);
        } finally {
          await shot(page, `${at}-one`);
          await page.close();
        }
      }, 60_000);

      for (const me of [SAM, PRIYA])
        test(`a shared conversation's saved line draws it for ${me.name}, in ${at}`, async () => {
          const page = await open({
            engine,
            theme,
            width,
            screen: "shared",
            me,
            line: { now: botLine() },
          });
          try {
            await drawnChart(page);
          } finally {
            await shot(page, `${at}-shared-${me.userId}`);
            await page.close();
          }
        }, 60_000);

      test(`a group's saved line draws it, in ${at}`, async () => {
        const page = await open({
          engine,
          theme,
          width,
          screen: "group",
          me: PRIYA,
          line: {
            now: botLine({ askedBy: undefined, ownerUserId: PRIYA.userId }),
          },
        });
        try {
          await drawnChart(page);
        } finally {
          await shot(page, `${at}-group`);
          await page.close();
        }
      }, 60_000);

      for (const me of [SAM, PRIYA])
        test(`a running line draws it live for ${me.name}, in ${at}`, async () => {
          const page = await open({
            engine,
            theme,
            width,
            screen: "shared",
            me,
            line: {
              now: botLine({
                text: "",
                status: "running",
                runId: "r1",
                steps: [],
              }),
            },
          });
          try {
            await page.waitForFunction(() => window.following, undefined, {
              timeout: 15_000,
            });
            const say = (event: Record<string, unknown>, id: string) =>
              page.evaluate((frame) => window.say(frame as never), {
                ...event,
                metadata: { cpki_event_id: id },
              });
            await say(
              {
                type: "TOOL_CALL_START",
                toolCallId: CHART_CALL,
                toolCallName: "showBarChart",
              },
              "e1",
            );
            const half = CHART_ARGS.indexOf('{"label":"East"');
            await say(
              {
                type: "TOOL_CALL_ARGS",
                toolCallId: CHART_CALL,
                delta: CHART_ARGS.slice(0, half),
              },
              "e2",
            );
            await page
              .locator("figure[data-slot=gallery-frame]")
              .waitFor({ timeout: 15_000 });
            await shot(page, `${at}-live-drawing-${me.userId}`);
            await say(
              {
                type: "TOOL_CALL_ARGS",
                toolCallId: CHART_CALL,
                delta: CHART_ARGS.slice(half),
              },
              "e3",
            );
            await say({ type: "TOOL_CALL_END", toolCallId: CHART_CALL }, "e4");
            await say(
              {
                type: "TOOL_CALL_RESULT",
                toolCallId: CHART_CALL,
                content: CHART_DRAWN,
              },
              "e5",
            );
            await say(
              {
                type: "TEXT_MESSAGE_CONTENT",
                messageId: "m",
                delta: "Here's a sample chart.",
              },
              "e6",
            );
            await drawnChart(page);
          } finally {
            await shot(page, `${at}-live-${me.userId}`);
            await page.close();
          }
        }, 60_000);
    }
});
