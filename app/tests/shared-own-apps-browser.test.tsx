import { afterAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { ME_PATH, meBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { answerGroupRead, type GroupFixture } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Each person's own apps in a shared conversation (Bot Admin), in a real browser: Marcus's answer
 * from his own Gmail as he reads it (under a lock, "only you can see this", with Share with the chat
 * and Keep to me) and as Priya reads it (only that Ada is checking his own apps), Priya's kept answer,
 * and the connect card an asker who hasn't connected gets. For the screenshots the slice is looked at
 * by, and to hold the words each reader may see.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/shared-own-apps-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit (Safari's engine). With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as <reader>-<engine>-<theme>.png.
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
const CHANNEL = "launch";
const THEMES = ["light", "dark"] as const;
const ADA = "ada";
const PRIYA = {
  userId: "priya",
  email: "priya@acme.test",
  name: "Priya Shah",
  creator: true,
};
const MARCUS = {
  userId: "marcus",
  email: "marcus@acme.test",
  name: "Marcus Lee",
  creator: false,
};
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 16, 9, minute)).toISOString();

const group: GroupFixture = {
  bots: [{ id: ADA, name: "Ada" }],
  people: [PRIYA, MARCUS],
  messages: [
    {
      id: "m1",
      ownerUserId: MARCUS.userId,
      agentId: null,
      text: "@Ada check my inbox for anything about the launch",
      status: "completed",
      createdAt: at(1),
    },
    {
      id: "m1:ada",
      ownerUserId: MARCUS.userId,
      agentId: ADA,
      text: "I'm checking Gmail privately for Marcus.",
      status: "completed",
      createdAt: at(2),
    },
    {
      id: "m1:ada:own",
      ownerUserId: MARCUS.userId,
      agentId: ADA,
      text: "Two emails about the launch:\n\n- **Dana**: the venue moved to Pier 9.\n- **Sam**: the press kit is ready for review.",
      status: "completed",
      createdAt: at(3),
      private: { personId: MARCUS.userId, state: "held", apps: ["Gmail"] },
    },
    {
      id: "m2",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "@Ada and my calendar for Thursday?",
      status: "completed",
      createdAt: at(4),
    },
    {
      id: "m2:ada:own",
      ownerUserId: PRIYA.userId,
      agentId: ADA,
      text: "Connect your Google Calendar and I'll check it for you.",
      status: "completed",
      createdAt: at(5),
      private: {
        personId: PRIYA.userId,
        state: "held",
        apps: ["Google Calendar"],
        connectApp: { appId: "googlecalendar", title: "Google Calendar" },
      },
    },
  ],
};

/** The transcript as the server sends it to this reader: nobody else's private words. */
function seenBy(reader: string): GroupFixture {
  return {
    ...group,
    messages: group.messages.map((line) => {
      const privately = line.private as
        | { personId: string; state: string; connectApp?: unknown }
        | undefined;
      if (!privately || privately.personId === reader) return line;
      const { connectApp: _hidden, ...rest } = privately;
      return { ...line, text: "", private: rest };
    }),
  };
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "shared-own-apps-browser.fixture.tsx")],
    target: "browser",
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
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

let script: string;
if (asked) script = await bundle();
const browsers = new Map<string, Browser>();

afterAll(async () => {
  await Promise.all([...browsers.values()].map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function browserFor(name: "chromium" | "webkit"): Promise<Browser> {
  const known = browsers.get(name);
  if (known) return known;
  const playwright = await import("playwright-core");
  const browser =
    name === "chromium"
      ? await playwright.chromium.launch({ channel: "chromium" })
      : await playwright.webkit.launch();
  browsers.set(name, browser);
  return browser;
}

async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const content = await stylesheet([...new Set(classes)]);
  await page.evaluate((css) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = css;
  }, content);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

/** A fetch-shaped answer from the app's test helpers, handed to the browser as it is. */
async function fulfil(route: Route, response: Response) {
  await route.fulfill({
    status: response.status,
    contentType: response.headers.get("content-type") ?? "application/json",
    body: await response.text(),
  });
}

async function open(
  engine: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  reader: typeof PRIYA,
): Promise<Page> {
  const browser = await browserFor(engine);
  const page = await browser.newPage({
    viewport: { width: 1100, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const transcript = seenBy(reader.userId);
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/")) {
      const init = { method: request.method() };
      if (url.pathname === ME_PATH)
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(
            meBody({
              user: {
                id: reader.userId,
                email: reader.email,
                name: reader.name,
                role: "user",
              },
            }),
          ),
        });
      const bots = answerBotsList(url, init, {
        visible: [{ id: ADA, name: "Ada", avatarSeed: ADA }],
      });
      if (bots) return fulfil(route, bots);
      const read = answerGroupRead(url, init, CHANNEL, transcript);
      if (read) return fulfil(route, read);
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return fulfil(route, approvals);
      // Anything else this screen reads (connections, presence): empty, as a quiet server answers.
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ connections: [], waits: [], nextCursor: null }),
      });
    }
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page
    .getByText("@Ada and my calendar for Thursday?")
    .waitFor({ state: "attached" });
  await restyle(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe.skipIf(!asked)(
  "answers from a person's own apps in a shared conversation",
  () => {
    for (const engine of engines)
      for (const theme of THEMES) {
        test(`Marcus reads his own answer with Share with the chat and Keep to me, and nobody's card but his, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme, MARCUS);
          await page.getByText("the venue moved to Pier 9.").waitFor();
          await expectSettled(() =>
            page.getByRole("button", { name: "Share with the chat" }).count(),
          ).toBe(1);
          await expectSettled(() =>
            page.getByRole("button", { name: "Keep to me" }).count(),
          ).toBe(1);
          // Priya's connect card is hers alone.
          await expectSettled(() =>
            page.getByText(/Connect your own Google Calendar/).count(),
          ).toBe(0);
          await shoot(page, `asker-marcus-${engine}-${theme}`);
        }, 60_000);

        test(`Priya reads only that Ada is checking Marcus's own apps, and gets her own connect card, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme, PRIYA);
          await page
            .getByText(
              "Ada answered Marcus Lee from their own Gmail. Only Marcus Lee sees it.",
            )
            .waitFor();
          await expectSettled(() => page.getByText("Pier 9").count()).toBe(0);
          await page
            .getByText(/Connect your own Google Calendar account/)
            .waitFor();
          await restyle(page);
          await shoot(page, `other-priya-${engine}-${theme}`);
        }, 60_000);
      }
  },
);
