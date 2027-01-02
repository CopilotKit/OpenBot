import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContextOptions,
  BrowserType,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { PREFERENCES_PATH, personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  ROUTE_PATH,
} from "./conversations-api";
import {
  catalogueBody,
  MODEL_CATALOGUE_PATH,
  modelChoiceConversation,
} from "./models-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * A MODEL PICKED IN A NEW CONVERSATION WITH NOBODY IN TO:, BEFORE OPENBOT HAS PICKED THE BOT.
 *
 * Reported from dogfooding: the new-message view (the sidebar's +) offered no model picker, which
 * kept a person from using OpenBot over another assistant when they wanted a particular model for a
 * job. Home already offered one. A new conversation offered it only with one Bot in To: that runs
 * on OpenBot's model; with To: empty, where OpenBot picks the Bot, there was none.
 *
 * Now nobody in To: is home's composer, picker included: it starts on the catalogue's default, and
 * the pick is saved with the conversation of the Bot OpenBot picks, before the first message runs.
 * A Bot that picks its own model saves nothing, and the person is told so, as home tells them.
 *
 * In a real browser, through the app's own routes (new-conversation-picked-model.fixture.tsx): the
 * new conversation, its picker and composer, the start sequence and the conversation it opens. Only
 * OpenBot's API and the Bot's run are the server below.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/new-conversation-picked-model.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine OpenBot
 * Desktop's Mac window draws with, as CI runs it. With OPENBOT_APP_SHOTS=<dir> the screen is saved
 * as new-conversation-picked-model-<to>-<step>-<engine>-<width>-<theme>.png.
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
const QUESTION = "Summarise the quarter in one line.";
const ANSWER = "Revenue grew, and costs held steady.";

const bot = (id: string, name: string, runsOnOpenBotModel: boolean) => ({
  ...getGetBotResponseMock().bot,
  id,
  name,
  title: "Analyst",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "public" as const,
  runsOnOpenBotModel,
  packageBotId: null as string | null,
  defaultModel: null,
});

/** A Bot on OpenBot's own model: it takes the pick. The default Bot. */
const TERRA = {
  ...bot("terra-bot", "Terra Bot", true),
  packageBotId: "general-assistant" as string | null,
};
/** A Bot connected from outside OpenBot: it picks its own model. */
const OUTSIDE = bot("outside-bot", "Outside Bot", false);
const ROSTER = [TERRA, OUTSIDE];

const CATALOGUE = {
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
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
};

/*
 * A PERSON WITH SEVERAL AI CONNECTIONS, as reported from dogfooding on OpenBot Cloud: a ChatGPT
 * plan, their default, whose GPT-6.2 Sol thinks at Low unless asked, and a Claude plan, whose
 * default is Claude Opus 5.5. They picked Claude Opus 5.5 at Extra high on a new message, OpenBot
 * handed it to General Assistant, and the conversation's picker then said GPT-6.2 Sol · Low while
 * the run went on Opus: the server keeps a picked model that is its connection's own default as
 * null, on that connection, and the picker read null as the default connection's default.
 */
const SOL = {
  id: "gpt-6.2-sol",
  label: "GPT-6.2 Sol",
  vendor: "openai",
  efforts: ["low", "medium", "high", "xhigh"],
  defaultEffort: "low",
};
const ASTRA = {
  id: "gpt-6.2-astra",
  label: "GPT-6.2 Astra",
  vendor: "openai",
  efforts: ["low", "medium", "high", "xhigh"],
  defaultEffort: "medium",
};
const OPUS = {
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
  vendor: "anthropic",
  efforts: ["low", "medium", "high", "xhigh", "max"],
  defaultEffort: "high",
};
const SONNET = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5",
  vendor: "anthropic",
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
};
const CHATGPT_PLAN = {
  id: "openai",
  owner: "personal",
  provider: "openai",
  login: "plan",
  source: "chatgpt",
  isDefault: true,
  ready: true,
  problem: null,
  default: SOL.id,
  models: [SOL, ASTRA],
  listed: true,
};
const CLAUDE_PLAN = {
  id: "anthropic",
  owner: "personal",
  provider: "anthropic",
  login: "plan",
  source: "claude",
  isDefault: false,
  ready: true,
  problem: null,
  default: OPUS.id,
  models: [OPUS, SONNET],
  listed: true,
};
const PLANS = {
  provider: "openai",
  source: "chatgpt",
  exposure: "all",
  default: SOL.id,
  choosable: true,
  models: CHATGPT_PLAN.models,
  connections: [CHATGPT_PLAN, CLAUDE_PLAN],
};
type Connection = typeof CHATGPT_PLAN;
/** Built into OpenBot, with no default model of its own: the run takes the person's pick. */
const GENERAL = {
  ...bot("general-assistant", "General Assistant", true),
  packageBotId: "general-assistant" as string | null,
};
/** A Bot whose owner set its default model, GPT-6.2 Astra, on a ChatGPT plan. */
const ASTRA_BOT = {
  ...bot("astra-bot", "Astra Bot", true),
  defaultModel: { model: ASTRA.id, effort: null, source: "chatgpt" },
};

type Pick = {
  model: string | null;
  effort: string | null;
  connection?: string | null;
};

/** What the server knows: the catalogue the person picks from, and their Bots. */
let catalogue: Record<string, unknown> = CATALOGUE;
let roster: (typeof TERRA | typeof ASTRA_BOT)[] = ROSTER;
/** The connections a pick can name, the default first. None: one connection, as before. */
const connectionsOf = () =>
  (catalogue.connections as Connection[] | undefined) ?? [];
/** A connection by id, or the default for none. */
const connectionNamed = (id: string | null | undefined) =>
  connectionsOf().find((one) => (id ? one.id === id : one.isDefault));
/** The default of the Bot a conversation is with, as saved when it was made. */
const botDefaultOf = (botId: string) =>
  (roster.find((one) => one.id === botId)?.defaultModel ?? null) as {
    model: string;
    effort: string | null;
    source: string;
  } | null;

/**
 * What a conversation's run answers on, as the server decides it (channels/model-choice.ts on the
 * server, `resolveFor`): a pick on a connection runs there, its model or that connection's default;
 * no model picked, the Bot's default; otherwise the pick, or the default.
 */
function runModelOf(conversation: { botId: string; pick: Pick }): string {
  const { pick } = conversation;
  const named = pick.connection ? connectionNamed(pick.connection) : undefined;
  if (named) return `${pick.model ?? named.default} ${pick.effort}`;
  const botDefault = botDefaultOf(conversation.botId);
  if (!pick.model && botDefault)
    return `${botDefault.model} ${botDefault.effort}`;
  return `${pick.model ?? catalogue.default} ${pick.effort}`;
}

/** The Bot OpenBot picks for the next message. */
let routeTo: typeof TERRA | typeof ASTRA_BOT = TERRA;
/**
 * The header each page sends with every request, naming the page. The server is shared by every
 * test in the file, and a page closed at the end of one test can still have a request on its way
 * (its first message's run, sent as the conversation opened): it lands in the next test. Each step
 * is written to the trail of the page that asked for it, so a test reads only its own page's.
 */
const PAGE_HEADER = "x-openbot-test-page";
/** Every page's routings, starts, saves and runs, in the order the server took them, by page. */
const trails = new Map<string, string[]>();
let pages = 0;
/** The trail of the page the current test opened. */
let trail: string[] = [];

/** Write `step` to the trail of the page `request` came from. */
function note(request: Request, step: string) {
  trails.get(request.headers.get(PAGE_HEADER) ?? "")?.push(step);
}
let made = 0;
/** The conversations made, by id: their Bot, their thread and the model pick saved for them. */
const conversations = new Map<
  string,
  {
    botId: string;
    threadId: string;
    pick: Pick;
    /** The model and effort its last run answered on, as `runModelOf` decides. */
    ranOn?: string;
  }
>();

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

/** The run, streamed as the runtime streams it. */
function run(threadId: string, runId: string): Response {
  const messageId = `${runId}-answer`;
  return new Response(
    [
      { type: "RUN_STARTED", threadId, runId },
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWER },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId, runId },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function conversationBody(id: string) {
  const conversation = conversations.get(id);
  const owner = roster.find((one) => one.id === conversation?.botId) ?? TERRA;
  return {
    id,
    name: owner.name,
    botIds: [owner.id],
    threadId: conversation?.threadId ?? `thread-${id}`,
    active: true,
    lastMessageAt: null,
  };
}

/** What the server answers for the API and the runtime. */
async function answer(request: Request, path: string): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: Object.fromEntries(
        roster.map((one) => [
          one.id,
          { description: "Fixture", capabilities: {} },
        ]),
      ),
      mode: "sse",
      telemetryDisabled: true,
    });
  if (/\/agent\/[^/]+\/run$/.test(path)) {
    const body = (await request.json()) as { threadId: string; runId: string };
    note(request, "run");
    for (const conversation of conversations.values())
      if (conversation.threadId === body.threadId)
        conversation.ranOn = runModelOf(conversation);
    return run(body.threadId, body.runId);
  }
  if (path === ROUTE_PATH && request.method === "POST") {
    const body = (await request.json()) as { botId?: string };
    // Recorded for a Bot the person named; picked by OpenBot for a message nobody was named for.
    if (!body.botId) note(request, "route");
    const to = roster.find((one) => one.id === body.botId) ?? routeTo;
    return json({
      botId: to.id,
      name: to.name,
      reason: "matched",
      fallback: false,
      viaMention: false,
    });
  }
  if (path === CONVERSATIONS_PATH && request.method === "POST") {
    const body = (await request.json()) as { botIds: string[] };
    made += 1;
    const id = `conversation-${made}`;
    conversations.set(id, {
      botId: body.botIds[0] ?? TERRA.id,
      threadId: `thread-${made}`,
      pick: { model: null, effort: null },
    });
    note(request, "create");
    return json({ conversation: conversationBody(id) }, 201);
  }
  const chosen = modelChoiceConversation(path);
  if (chosen !== undefined) {
    const conversation = conversations.get(chosen);
    if (!conversation)
      return Response.json(
        { status: 404, detail: "Not found." },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    if (request.method === "PUT") {
      const pick = (await request.json()) as Pick & { pinModel?: boolean };
      note(request, `save ${pick.model} ${pick.effort}`);
      /*
       * As the server keeps it (`saveOn`): a model that is its connection's own default is kept as
       * null, unless it is pinned, and a pick on a connection keeps that connection.
       */
      const on = connectionNamed(pick.connection);
      const own = on?.default ?? catalogue.default;
      conversation.pick = {
        model: pick.model === own && !pick.pinModel ? null : pick.model,
        effort: pick.effort,
        ...(pick.connection && on ? { connection: on.id } : {}),
      };
    }
    // As a read answers it: the connection a pick runs on, and the Bot's default it was made with.
    const botDefault = botDefaultOf(conversation.botId);
    return json({
      model: conversation.pick.model,
      effort: conversation.pick.effort,
      ...(connectionsOf().length > 0
        ? { connection: conversation.pick.connection ?? null, stopped: null }
        : {}),
      ...(botDefault ? { defaultModel: botDefault } : {}),
    });
  }
  if (path === MODEL_CATALOGUE_PATH) return json(catalogueBody(catalogue));
  const conversation = path.match(/\/conversations\/([^/]+)$/);
  if (conversation && conversations.has(conversation[1]))
    return json({ conversation: conversationBody(conversation[1]) });
  if (path === CONVERSATIONS_PATH)
    return json({ conversations: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path)) return json({ messages: [] });
  if (path === `${ORGANIZATION_PATH}/bots`)
    return json({ bots: roster, nextCursor: null });
  for (const one of roster) {
    if (path === `${ORGANIZATION_PATH}/bots/${one.id}`)
      return json({ bot: one });
    // How the Bot works: on its own, so a Bot on OpenBot's model takes a pick.
    if (path === `${ORGANIZATION_PATH}/bots/${one.id}/delegation`)
      return json({
        botId: one.id,
        mode: "self",
        model: null,
        effort: null,
        instructions: "",
        agents: [
          {
            id: "bag_openbot",
            name: "OpenBot",
            description: "OpenBot's own agent.",
            kind: "openbot",
            available: true,
          },
        ],
        canManage: true,
      });
  }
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
        role: "admin",
      }),
      openbotVersion: "v1.2.1",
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

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "new-conversation-picked-model.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The chat loads a map library only when a Bot draws a map. Nothing here does.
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
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** Every `.tsx` under a directory of the app's source, as paths from `src`. */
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

/** The app's stylesheet, built by Tailwind for every class the screens here can draw. */
async function stylesheet(): Promise<string> {
  const classes = [
    ...sources("components"),
    "routes/_authed/_app/channel/new.tsx",
    "routes/_authed/_app/channel/$channelId.tsx",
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

const browsers = new Map<string, Browser>();
const phones = new Map<string, BrowserContextOptions>();
let script: string;
let css: string;

function html(theme: string): string {
  return `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`;
}

async function reply(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/screens.js")
    return new Response(script, {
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
  if (path.startsWith("/api/")) return answer(request, path);
  return new Response(html(url.searchParams.get("theme") ?? "light"), {
    headers: { "content-type": "text/html" },
  });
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
    // A phone's screen, touch and pointer: an iPhone's in WebKit, an Android phone's in Chromium.
    const { defaultBrowserType: _, ...phone } =
      playwright.devices[engine === "webkit" ? "iPhone 15" : "Pixel 7"];
    phones.set(engine, { ...phone, viewport: { width: 390, height: 844 } });
    const type: BrowserType = playwright[engine];
    // The CI job installs full Chromium without the headless shell.
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

type Theme = "light" | "dark";

/** A fresh page on `path`, with nothing kept from another test, once its message box is there. */
async function open(
  engine: string,
  path: string,
  {
    theme = "light",
    width = 1440,
    phone = false,
    mode = "all",
    plans = false,
    answers,
  }: {
    theme?: Theme;
    width?: number;
    /** A phone in the engine's own kind: its touch screen, at 390px. */
    phone?: boolean;
    /** How the picker offers models (lib/models/picker-mode.ts). */
    mode?: "all" | "simplified";
    /** A ChatGPT plan and a Claude plan, and the Bots General Assistant and Astra Bot (`PLANS`). */
    plans?: boolean;
    /** The Bot that is the person's own General Assistant, where an untagged message goes. */
    answers?: typeof TERRA | typeof ASTRA_BOT;
  } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  pages += 1;
  const id = `page-${pages}`;
  trail = [];
  trails.set(id, trail);
  catalogue = plans ? PLANS : CATALOGUE;
  roster = plans ? [GENERAL, ASTRA_BOT] : ROSTER;
  routeTo = answers ?? (plans ? GENERAL : TERRA);
  if (answers)
    roster = roster.map((one) => ({
      ...one,
      packageBotId: one.id === answers.id ? "general-assistant" : null,
    }));
  const page = await browser.newPage({
    ...(phone
      ? phones.get(engine)
      : { viewport: { width, height: width < 768 ? 844 : 900 } }),
    colorScheme: theme,
    extraHTTPHeaders: { [PAGE_HEADER]: id },
  });
  page.on("pageerror", (error) => console.error(error));
  // Most cases pick from the full list of models and efforts: All models.
  await page.addInitScript(
    ([key, mode]) => window.localStorage.setItem(key, mode),
    [PICKER_MODE_STORAGE_KEY, mode],
  );
  const [pathname, search = ""] = path.split("?");
  const query = new URLSearchParams(search);
  query.set("theme", theme);
  await page.goto(`http://127.0.0.1:${port}${pathname}?${query}`);
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  return page;
}

/** The composer's model picker, named for what it shows. */
function picker(page: Page, shows: string) {
  return page.getByRole("combobox", { name: `Model: ${shows}` });
}

/** Pick GPT-6.1 Terra at Extra high, starting from the catalogue's default. */
async function pickTerraExtraHigh(page: Page) {
  // The catalogue's default, at its own default effort, until the person picks.
  await picker(page, "GPT-5.5, thinking: Medium").click();
  await page.getByRole("option", { name: "GPT-6.1 Terra" }).click();
  await page.getByRole("option", { name: "Extra high" }).click();
  await picker(page, "GPT-6.1 Terra, thinking: Extra high").waitFor();
}

/** Write the first message and send it. */
async function send(page: Page) {
  await page.getByRole("textbox", { name: "Message" }).click();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press("Enter");
}

describe.skipIf(!asked)(
  "a model picked in a new conversation with nobody in To:",
  () => {
    for (const engine of engines) {
      test(`is saved with the conversation of the person's own General Assistant, before it runs (${engine})`, async () => {
        const page = await open(engine, "/channel/new");
        try {
          await still(page);
          await pickTerraExtraHigh(page);
          // Nothing is saved while there is no conversation, nor a Bot.
          expect(trail).toEqual([]);
          await send(page);
          await page.waitForURL(/\/channel\/conversation-\d+$/);
          const id = new URL(page.url()).pathname.split("/").pop() ?? "";
          // The conversation the Bot answers in opens on the pick, read back from the server.
          await picker(page, "GPT-6.1 Terra, thinking: Extra high").waitFor({
            timeout: 15_000,
          });
          await page
            .getByRole("log")
            .filter({ hasText: ANSWER })
            .waitFor({ timeout: 15_000 });
          expect(conversations.get(id)).toMatchObject({
            botId: TERRA.id,
            pick: { model: "gpt-6.1-terra", effort: "xhigh" },
          });
          // Saved after the conversation was made and before its first message ran.
          expect(trail.slice(0, 3)).toEqual([
            "create",
            "save gpt-6.1-terra xhigh",
            "run",
          ]);
        } finally {
          await page.close();
        }
      }, 60_000);

      /*
       * Reported from an iPhone: in Simplified, a size tapped on the slider showed in the popup,
       * but a tap outside to close it lost it, and the conversation ran on the size before. Base
       * UI's slider never committed a tap from a finger (tests/model-picker-touch.test.tsx).
       */
      test(`on a phone, a size tapped on the slider is saved and run, after a tap outside closes it (${engine})`, async () => {
        const page = await open(engine, "/channel/new", {
          phone: true,
          mode: "simplified",
        });
        try {
          await still(page);
          const trigger = page.locator("[data-slot=composer-model]");
          // The catalogue's default, a model no size runs, named by its name.
          await expectSettled(() => trigger.getAttribute("aria-label")).toBe(
            "Model: GPT-5.5 · Medium",
          );
          await trigger.tap();
          const popup = page.locator("[data-slot=model-picker-simple]");
          const stops = popup.locator("[data-slot=slider-stop]");
          await stops.first().waitFor();
          await still(page);
          const last = await steadyBox(stops.last());
          if (!last) throw new Error("no last stop");
          await page.touchscreen.tap(
            last.x + last.width / 2,
            last.y + last.height / 2,
          );
          // The popup says the size at once; it always did.
          await popup.getByRole("heading", { name: "Extra large" }).waitFor();
          await shoot(
            page,
            `new-conversation-picked-model-phone-tapped-${engine}`,
          );
          // A tap outside, on the page above the composer, closes it, and the size stays picked.
          await page.touchscreen.tap(195, 200);
          await popup.waitFor({ state: "hidden" });
          await page
            .locator(
              '[data-slot=composer-model][aria-label="Model: Extra large, GPT-6.1 Terra · Extra high"]',
            )
            .waitFor();
          await shoot(
            page,
            `new-conversation-picked-model-phone-closed-${engine}`,
          );
          await page.getByRole("textbox", { name: "Message" }).tap();
          await page.keyboard.type(QUESTION);
          await page.getByRole("button", { name: /^Send/ }).tap();
          await page.waitForURL(/\/channel\/conversation-\d+$/);
          const id = new URL(page.url()).pathname.split("/").pop() ?? "";
          await page
            .getByRole("log")
            .filter({ hasText: ANSWER })
            .waitFor({ timeout: 15_000 });
          // Saved with the conversation, before its first message ran on it.
          expect(conversations.get(id)).toMatchObject({
            botId: TERRA.id,
            pick: { model: "gpt-6.1-terra", effort: "xhigh" },
          });
          expect(trail.slice(0, 3)).toEqual([
            "create",
            "save gpt-6.1-terra xhigh",
            "run",
          ]);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`is not saved for a Bot that picks its own model, and says so (${engine})`, async () => {
        const page = await open(engine, "/channel/new", { answers: OUTSIDE });
        try {
          await still(page);
          await pickTerraExtraHigh(page);
          await send(page);
          await page
            .getByText(
              "Outside Bot picks its own model, so it doesn't use the one you picked.",
            )
            .waitFor({ timeout: 15_000 });
          await page.waitForURL(/\/channel\/conversation-\d+$/);
          /*
           * Opening the conversation is what sends the first message, so its run starts here.
           * Wait for the Bot's answer: the run is recorded in the trail the tests share, and one
           * still in flight when this page closes can be recorded after the next test has emptied
           * it (the "saved" test, in WebKit, once saw `["run"]` right after picking a model).
           */
          await page
            .getByRole("log")
            .filter({ hasText: ANSWER })
            .waitFor({ timeout: 15_000 });
          await shoot(page, `new-conversation-picked-model-not-used-${engine}`);
          const id = new URL(page.url()).pathname.split("/").pop() ?? "";
          expect(conversations.get(id)).toMatchObject({
            botId: OUTSIDE.id,
            pick: { model: null, effort: null },
          });
          expect(trail.some((step) => step.startsWith("save"))).toBe(false);
        } finally {
          await page.close();
        }
      }, 60_000);

      /*
       * Reported from dogfooding: Claude Opus 5.5 at Extra high, picked on a new message, ran on
       * Opus, but the conversation it opened on General Assistant said GPT-6.2 Sol · Low.
       */
      for (const layout of [
        { name: "desktop-light", phone: false, theme: "light" },
        { name: "phone-dark", phone: true, theme: "dark" },
      ] as const)
        test(`a model picked on another AI connection is the one the Bot's conversation shows and runs (${engine}, ${layout.name})`, async () => {
          const page = await open(engine, "/channel/new", {
            plans: true,
            phone: layout.phone,
            theme: layout.theme,
          });
          const shot = (step: string) =>
            `model-pick-handoff-${step}-${engine}-${layout.name}`;
          try {
            await still(page);
            await shoot(page, shot("1-new"));
            await picker(page, "GPT-6.2 Sol, thinking: Low").click();
            await page.getByRole("button", { name: /^Claude plan/ }).click();
            await page.getByRole("option", { name: "Claude Opus 5.5" }).click();
            await page.getByRole("option", { name: "Extra high" }).click();
            await picker(
              page,
              "Claude Opus 5.5, thinking: Extra high",
            ).waitFor();
            await shoot(page, shot("2-picked"));
            if (layout.phone) {
              // On a phone, Return is a new line: the Send button sends.
              await page.getByRole("textbox", { name: "Message" }).tap();
              await page.keyboard.type(QUESTION);
              await page.getByRole("button", { name: /^Send/ }).tap();
            } else await send(page);
            await page.waitForURL(/\/channel\/conversation-\d+$/);
            const id = new URL(page.url()).pathname.split("/").pop() ?? "";
            await page
              .getByRole("log")
              .filter({ hasText: ANSWER })
              .waitFor({ timeout: 15_000 });
            // Kept as the server keeps it: that connection's default, on that connection.
            expect(conversations.get(id)).toMatchObject({
              botId: GENERAL.id,
              pick: { model: null, effort: "xhigh", connection: "anthropic" },
              ranOn: `${OPUS.id} xhigh`,
            });
            // The conversation's picker says what the run answers on.
            await picker(
              page,
              "Claude Opus 5.5, thinking: Extra high",
            ).waitFor();
            await shoot(page, shot("3-conversation"));
          } finally {
            await page.close();
          }
        }, 60_000);

      test(`a pick that isn't the Bot's default runs over it, and the conversation shows it (${engine})`, async () => {
        const page = await open(engine, "/channel/new", {
          plans: true,
          answers: ASTRA_BOT,
        });
        try {
          await still(page);
          // The default model, at a harder effort than its own.
          await picker(page, "GPT-6.2 Sol, thinking: Low").click();
          await page.getByRole("option", { name: "High", exact: true }).click();
          await picker(page, "GPT-6.2 Sol, thinking: High").waitFor();
          await send(page);
          await page.waitForURL(/\/channel\/conversation-\d+$/);
          const id = new URL(page.url()).pathname.split("/").pop() ?? "";
          await page
            .getByRole("log")
            .filter({ hasText: ANSWER })
            .waitFor({ timeout: 15_000 });
          await shoot(page, `model-pick-handoff-4-bot-default-${engine}`);
          // Not GPT-6.2 Astra, the Bot's own default: the person picked.
          expect(conversations.get(id)?.ranOn).toBe(`${SOL.id} high`);
          await picker(page, "GPT-6.2 Sol, thinking: High").waitFor();
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`untouched, a new message runs on the Bot's own default, and says so (${engine})`, async () => {
        const page = await open(engine, "/channel/new", {
          plans: true,
          answers: ASTRA_BOT,
        });
        try {
          await still(page);
          await send(page);
          await page.waitForURL(/\/channel\/conversation-\d+$/);
          const id = new URL(page.url()).pathname.split("/").pop() ?? "";
          await page
            .getByRole("log")
            .filter({ hasText: ANSWER })
            .waitFor({ timeout: 15_000 });
          expect(trail.some((step) => step.startsWith("save"))).toBe(false);
          expect(conversations.get(id)?.ranOn).toBe(`${ASTRA.id} null`);
          await picker(page, "GPT-6.2 Astra, thinking: Medium").waitFor();
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);

/** Save the page as it is now, styled and still. */
async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The new conversation as each kind of To: draws it: nobody (OpenBot picks), and one Bot. */
const TO = [
  { to: "nobody", path: "/channel/new" },
  { to: "one-bot", path: `/channel/new?agent=${TERRA.id}` },
] as const;

describe.skipIf(!asked || !shots)(
  "the new conversation's model picker, as it looks",
  () => {
    for (const engine of engines)
      for (const width of [1440, 390])
        for (const theme of ["light", "dark"] as const)
          for (const { to, path } of TO)
            test(`${to}, ${engine} ${width} ${theme}`, async () => {
              const page = await open(engine, path, { theme, width });
              const name = (step: string) =>
                `new-conversation-picked-model-${to}-${step}-${engine}-${width}-${theme}`;
              try {
                await shoot(page, name("1-open"));
                await picker(page, "GPT-5.5, thinking: Medium").click();
                await page
                  .getByRole("option", { name: "GPT-6.1 Terra" })
                  .waitFor();
                await shoot(page, name("2-picker-open"));
                await page
                  .getByRole("option", { name: "GPT-6.1 Terra" })
                  .click();
                await page.getByRole("option", { name: "Extra high" }).click();
                await shoot(page, name("3-picked"));
                await send(page);
                await page
                  .getByRole("log")
                  .filter({ hasText: ANSWER })
                  .waitFor({ timeout: 15_000 });
                await shoot(page, name("4-conversation"));
              } finally {
                await page.close();
              }
            }, 60_000);
  },
);
