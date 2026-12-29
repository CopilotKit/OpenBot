import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { PREFERENCES_PATH, personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { CONVERSATIONS_PATH, ORGANIZATION_PATH } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { watchResizeLoops } from "./resize-loops";
import { browserBuild } from "./browser-bundle";

/**
 * BOT ADMIN ON HOME, IN A REAL BROWSER. Home with a Bot chosen before its conversation exists
 * (`/?bot=`), the app's own route (first-message-thinking.fixture.tsx), against a server that answers
 * the model list for that Bot as the server does where its Bot admin narrowed it
 * (getModelCatalogue with `bot`). The picker offers only the models the Bot allows, its default
 * among them, and keeps to the window. In light and dark, at 390 and at 1440.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/home-bot-model-picker-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each is saved as home-bot-model-picker-<engine>-<theme>-<width>.png.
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
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "deal-desk",
  name: "Deal Desk",
  title: "Deals",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "public" as const,
  runsOnOpenBotModel: true,
  packageBotId: null,
  defaultModel: { model: "gpt-6-sol", effort: null, source: "openai" },
};

/** The organization's list. */
const EVERYTHING = [
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", vendor: "openai" },
  { id: "gpt-6-sol", label: "GPT-6 Sol", vendor: "openai" },
  { id: "gpt-5.5", label: "GPT-5.5", vendor: "openai" },
  { id: "gpt-4.1", label: "GPT-4.1", vendor: "openai" },
];
/** What Deal Desk's Bot admin allows: its default, and one more. */
const DEAL_DESK_ALLOWS = new Set(["gpt-6-sol", "gpt-4.1"]);

/** The Bot each model list read named, or null for none. */
let catalogueReads: (string | null)[] = [];

function answer(request: Request, url: URL): Response {
  const path = url.pathname;
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT.id]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/model-catalogue")) {
    const bot = url.searchParams.get("bot");
    catalogueReads.push(bot);
    return json({
      provider: "openai",
      source: "openai",
      exposure: "allowed",
      choosable: true,
      listed: true,
      ...(bot === BOT.id
        ? {
            default: "gpt-6-sol",
            models: EVERYTHING.filter((one) => DEAL_DESK_ALLOWS.has(one.id)),
          }
        : { default: "gpt-5.5", models: EVERYTHING }),
    });
  }
  if (path === CONVERSATIONS_PATH && request.method === "GET")
    return json({ conversations: [], nextCursor: null });
  if (path === `${ORGANIZATION_PATH}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}`) return json({ bot: BOT });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}/delegation`)
    return json({
      botId: BOT.id,
      mode: "self",
      model: null,
      effort: null,
      instructions: "",
      agents: [],
      canManage: true,
    });
  if (/\/bots\/[^/]+\/grants$/.test(path)) return json(botGrantsBody());
  if (/\/bots\/[^/]+\/components$/.test(path))
    return json({ components: [], nextCursor: null });
  if (path === PREFERENCES_PATH) return json({});
  if (path === `${ORGANIZATION_PATH}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION_PATH}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.25",
    });
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  return Response.json(
    { status: 404, detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "first-message-thinking.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

function sources(dir: string): string[] {
  return readdirSync(join(APP, "src", dir), { withFileTypes: true }).flatMap(
    (entry) =>
      entry.isDirectory()
        ? sources(join(dir, entry.name))
        : entry.name.endsWith(".tsx")
          ? [join(dir, entry.name)]
          : [],
  );
}

async function stylesheet(): Promise<string> {
  const classes = [
    ...sources("components"),
    "routes/_authed/_app/index.tsx",
    "routes/_authed/_app/start.$startId.tsx",
    "routes/_authed/_app/channel/new.tsx",
    "routes/_authed/_app/channel/$channelId.tsx",
    "routes/_authed/_app/group/$channelId.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`{}]+/),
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
  return compiler.build([...new Set(classes)]);
}

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;
const browsers = new Map<string, Browser>();
let script: string;
let css: string;

function reply(request: Request): Response {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/screens.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path === "/chunks/start.js")
    return new Response("export {};", {
      headers: { "content-type": "text/javascript" },
    });
  if (path.startsWith("/files/")) {
    const font = join(
      packageDir("@fontsource-variable/inter"),
      "files",
      path.split("/").pop() ?? "",
    );
    if (existsSync(font)) return new Response(Bun.file(font));
  }
  if (path.startsWith("/api/")) return answer(request, url);
  const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
  return new Response(
    `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: reply,
  });
  port = server.port ?? 0;
  [script, css] = await Promise.all([bundle(), stylesheet()]);
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, 30_000);

describe.skipIf(!asked)("home's model picker with a Bot chosen", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`lists only the models the Bot allows, in ${engine}, ${theme}, ${window.width}px`, async () => {
          catalogueReads = [];
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          /** Every page error, by the step it came in, so a failure says where. */
          const errors: string[] = [];
          let step = "loading home";
          page.on("pageerror", (error) =>
            errors.push(`${step}: ${error.message}`),
          );
          const resizeLoops = await watchResizeLoops(page);
          // All models: the full list, where every model the Bot allows is named.
          await page.addInitScript(
            ([key]) => globalThis.localStorage.setItem(key, "all"),
            [PICKER_MODE_STORAGE_KEY],
          );
          try {
            await page.goto(
              `http://127.0.0.1:${port}/?bot=${BOT.id}&theme=${theme}`,
            );
            await page.getByRole("textbox", { name: "Message" }).waitFor();
            // On the Bot's own default, which the new conversation starts on.
            const trigger = page.getByRole("combobox", {
              name: /^Model: GPT-6 Sol/,
            });
            await trigger.waitFor();
            await page.evaluate(() => document.fonts.ready);
            await still(page);
            step = "opening the picker";
            await trigger.click();
            const models = page.getByRole("group", { name: "Models" });
            await models.getByRole("option").first().waitFor();
            await page.mouse.move(0, 0);
            await still(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `home-bot-model-picker-${engine}-${theme}-${window.width}.png`,
                ),
              });
            }
            await expectSettled(() =>
              models.locator("[data-slot=model-name]").allTextContents(),
            ).toEqual(["GPT-6 Sol", "GPT-4.1"]);
            expect(catalogueReads).toContain(BOT.id);
            const popup = await steadyBox(
              page.locator("[data-slot=combobox-content]"),
            );
            expect(popup).not.toBeNull();
            if (popup) {
              expect(popup.x).toBeGreaterThanOrEqual(-0.5);
              expect(popup.x + popup.width).toBeLessThanOrEqual(
                window.width + 0.5,
              );
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            // No page error, a "ResizeObserver loop" warning included, and no size watcher that
            // resizes what it watches in the same frame, which is what that warning comes from.
            expect(errors).toEqual([]);
            expect(await resizeLoops()).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
});
