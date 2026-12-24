import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { OPENBOT_UI } from "@/lib/copilot/a2ui";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { createArtifactsServer, DANA } from "./artifacts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * "Make this an artifact" under an answer a Bot drew, in a real browser.
 *
 * OpenBot's version of Claude's "Save as artifact" on its custom visuals: a drawn answer lives in
 * the conversation only, and the person keeps one with one press. The press is the person asking,
 * as an ordinary message, and the Bot makes the artifact with its own `artifact_create`, so a Bot
 * connected over plain AG-UI gets exactly what a built-in one does. The Bot here is that: a stock
 * AG-UI agent at the runtime's address, which knows nothing about OpenBot.
 *
 * The real conversation in the app's frame (make-artifact.fixture.tsx), with the native catalog
 * switched on, against a real HTTP server on this machine that answers at the API's and the
 * runtime's addresses. The conversation already holds a text answer, an artifact the Bot made, and
 * a packing list it drew; the person then asks for a trip budget, which the Bot draws.
 *
 * - Each drawn answer has the action; the text answer and the artifact's card have none.
 * - Pressing it under the budget sends the person's ask, naming the budget by its title.
 * - The Bot answers with `artifact_create`, and the budget's artifact card is drawn.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/make-artifact-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as make-artifact-<step>-<engine>-<theme>-<width>.png, taken before the step is
 * checked, so a run that fails still shows what the screen said.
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
const BOT_ID = "trip-planner";
const CONVERSATION = "trip-conversation";
const THREAD = "trip-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

const ASKED = "Plan a weekend trip budget I can change.";
const DRAWN_SAID =
  "Here's a budget you can change. Edit any cost to see the total.";
const ASK = "Make “Weekend trip budget” an artifact.";
const MADE_SAID = "It's an artifact now, so you can keep it and share it.";
/** Where this deployment's artifacts host is: the address a Bot's artifact tools answer with. */
const ARTIFACTS_HOST = "http://artifacts.openbot.test";
/** The same answer, with the artifact's link in the Bot's words, as a Bot often writes it. */
const MADE_LINKED = "It's an artifact now: open the [trip budget](LINK).";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "Trip Planner",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const PLAN_ID = "Sp4Lw8Kc2Vn6Qx1Rt9Mb3H";
const BUDGET_ID = "Wb7Tq2Hx5Kd9Lm3Ns6Pv1Z";

/** The artifacts this person can open: the plan the Bot made before, and the budget it will make. */
const artifacts = createArtifactsServer({
  me: DANA,
  artifacts: [
    {
      id: PLAN_ID,
      title: "Sintra weekend plan",
      kind: "document",
      owner: DANA,
      conversationId: CONVERSATION,
      versions: [
        {
          author: { kind: "bot", id: BOT_ID, name: "Trip Planner" },
          note: null,
          createdAt: "2026-12-04T09:02:00.000Z",
          content: {
            markdown:
              "# Sintra weekend plan\n\n## Saturday\n- Pena Palace in the morning\n- Lunch in the old town\n\n## Sunday\n- Quinta da Regaleira\n- Train back to Lisbon\n",
          },
        },
      ],
    },
    {
      id: BUDGET_ID,
      title: "Weekend trip budget",
      kind: "page",
      owner: DANA,
      conversationId: CONVERSATION,
      versions: [
        {
          author: { kind: "bot", id: BOT_ID, name: "Trip Planner" },
          note: null,
          createdAt: "2026-12-04T09:10:00.000Z",
          content: {
            files: {
              "App.tsx":
                "export default function App() {\n  return <h1>Weekend trip budget</h1>;\n}\n",
            },
            entry: "App.tsx",
          },
          thumbnail: "making",
        },
      ],
    },
  ],
});

const ref = (id: string, title: string, kind: string) => ({
  id,
  title,
  kind,
  version: 1,
  url: `${ARTIFACTS_HOST}/${id}`,
  visibility: "private",
});

type Component = Record<string, unknown> & { id: string; component: string };

/** An interface the Bot drew from the native catalog, as the runtime delivers it. */
function surfaceContent(
  surfaceId: string,
  dataModel: Record<string, unknown>,
  components: Component[],
) {
  return {
    surfaceId,
    target: "chat",
    catalogId: OPENBOT_UI.id,
    status: "ready",
    rejected: [],
    operations: [
      {
        version: "1.0",
        createSurface: { surfaceId, catalogId: OPENBOT_UI.id, dataModel },
      },
      { version: "1.0", updateComponents: { surfaceId, components } },
    ],
  };
}

const amount = (key: string, label: string): Component => ({
  id: key,
  component: "TextField",
  label,
  variant: "number",
  value: { "@path": `/${key}` },
});

const PACKING = surfaceContent("packing", {}, [
  { id: "root", component: "Column", children: ["title", "items"] },
  {
    id: "title",
    component: "Text",
    text: "Packing list",
    size: "lg",
    strong: true,
  },
  {
    id: "items",
    component: "Text",
    text: "Passport, charger, rain jacket and walking shoes.",
    color: "secondary",
  },
]);

const BUDGET = surfaceContent(
  "budget",
  { transport: 100, lodging: 250, food: 80 },
  [
    {
      id: "root",
      component: "Column",
      children: ["title", "total", "transport", "lodging", "food"],
    },
    {
      id: "title",
      component: "Text",
      text: "Weekend trip budget",
      size: "lg",
      strong: true,
    },
    {
      id: "total",
      component: "Text",
      strong: true,
      text: {
        "@call": "calc",
        args: {
          expression: "'Total $' + (transport + lodging + food)",
          transport: { "@path": "/transport" },
          lodging: { "@path": "/lodging" },
          food: { "@path": "/food" },
        },
      },
    },
    amount("transport", "Transport ($)"),
    amount("lodging", "Lodging ($)"),
    amount("food", "Food ($)"),
  ],
);

/** The conversation so far: a text answer, an artifact the Bot made, and a list it drew. */
const HISTORY = [
  {
    id: "ask-where",
    role: "user",
    content: "Where should I go for a weekend away from Lisbon?",
  },
  {
    id: "sintra-answer",
    role: "assistant",
    content:
      "Sintra is an easy weekend: forty minutes by train, with palaces, gardens and good walks.",
  },
  { id: "ask-plan", role: "user", content: "Write the plan up as a document." },
  {
    id: "making-plan",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "create-plan",
        type: "function",
        function: {
          name: "artifact_create",
          arguments: JSON.stringify({
            kind: "document",
            title: "Sintra weekend plan",
            content: { markdown: "# Sintra weekend plan" },
          }),
        },
      },
    ],
  },
  {
    id: "result-create-plan",
    role: "tool",
    toolCallId: "create-plan",
    content: JSON.stringify({
      ok: true,
      artifact: ref(PLAN_ID, "Sintra weekend plan", "document"),
    }),
  },
  { id: "ask-pack", role: "user", content: "What should I pack?" },
  {
    id: "packing-surface",
    role: "activity",
    activityType: "generative-ui-surface",
    content: PACKING,
  },
];

/** Everything the test's server holds now. */
type Scene = {
  /** Every run asked of the runtime. */
  runs: { messages: { role: string; content?: unknown }[] }[];
  /** The thread's history, as the platform's read returns it. */
  stored: unknown[];
  /** What the Bot says once it has made the artifact. */
  made?: string;
};
let scene: Scene;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const said = (messageId: string, text: string) => [
  { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
  { type: "TEXT_MESSAGE_END", messageId },
];

/** A run the page asks for, answered as a stock AG-UI agent would. */
function run(input: {
  threadId: string;
  runId: string;
  messages: { id: string; role: string; content?: unknown }[];
}): Response {
  scene.runs.push(input);
  const person = input.messages.filter((message) => message.role === "user");
  const last = person.at(-1)?.content;
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  const finished = {
    type: "RUN_FINISHED",
    threadId: input.threadId,
    runId: input.runId,
  };
  if (last === ASKED) {
    scene.stored = [
      ...scene.stored,
      ...person.slice(-1),
      {
        id: "budget-surface",
        role: "activity",
        activityType: "generative-ui-surface",
        content: BUDGET,
      },
      { id: "budget-said", role: "assistant", content: DRAWN_SAID },
    ];
    return sse([
      started,
      {
        type: "ACTIVITY_SNAPSHOT",
        messageId: "budget-surface",
        activityType: "generative-ui-surface",
        content: BUDGET,
      },
      ...said("budget-said", DRAWN_SAID),
      finished,
    ]);
  }
  if (last === ASK) {
    const args = JSON.stringify({
      kind: "page",
      title: "Weekend trip budget",
      content: { files: { "App.tsx": "…" }, entry: "App.tsx" },
    });
    const answer = JSON.stringify({
      ok: true,
      artifact: ref(BUDGET_ID, "Weekend trip budget", "page"),
    });
    scene.stored = [
      ...scene.stored,
      ...person.slice(-1),
      {
        id: "making-budget",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "create-budget",
            type: "function",
            function: { name: "artifact_create", arguments: args },
          },
        ],
      },
      {
        id: "result-create-budget",
        role: "tool",
        toolCallId: "create-budget",
        content: answer,
      },
      {
        id: "budget-made",
        role: "assistant",
        content: scene.made ?? MADE_SAID,
      },
    ];
    return sse([
      started,
      {
        type: "TOOL_CALL_START",
        toolCallId: "create-budget",
        toolCallName: "artifact_create",
        parentMessageId: "making-budget",
      },
      { type: "TOOL_CALL_ARGS", toolCallId: "create-budget", delta: args },
      { type: "TOOL_CALL_END", toolCallId: "create-budget" },
      {
        type: "TOOL_CALL_RESULT",
        messageId: "result-create-budget",
        toolCallId: "create-budget",
        content: answer,
        role: "tool",
      },
      ...said("budget-made", scene.made ?? MADE_SAID),
      finished,
    ]);
  }
  return sse([started, ...said(`reply-${input.runId}`, "Sure."), finished]);
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const approvals = approvalInboxResponse(path, {});
  if (approvals) return approvals;
  if (path.startsWith(`${ORGANIZATION}/artifacts`)) {
    const given = await artifacts.answer(
      request.method,
      url,
      Object.fromEntries(request.headers),
      request.method === "GET" ? undefined : await request.json(),
    );
    if (given)
      return given.json !== undefined
        ? Response.json(given.json, {
            status: given.status,
            headers: given.headers,
          })
        : new Response(given.text ?? null, {
            status: given.status,
            headers: given.headers,
          });
  }
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect"))
    return sse([
      { type: "RUN_STARTED", threadId: THREAD, runId: "history" },
      { type: "MESSAGES_SNAPSHOT", messages: scene.stored },
      { type: "RUN_FINISHED", threadId: THREAD, runId: "history" },
    ]);
  if (path.endsWith("/run")) return run(await request.json());
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: true });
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
        id: DANA.id,
        name: DANA.name ?? "Dana Whitfield",
        email: DANA.email,
        role: "member",
      }),
      openbotVersion: "v1.2.0",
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
      artifactsUrl: ARTIFACTS_HOST,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: "2026-12-04T10:20:30.000Z",
        threadId: THREAD,
        runId: null,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/[^/]+/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: "succeeded",
        endedAt: "2026-12-04T09:00:00.000Z",
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "make-artifact.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The catalog's Map loads it on demand; OpenBot omits Map and does not ship it.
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

/** Styled for everything now on the page: CopilotKit's stylesheet, then the app's. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: readFileSync(
      packageStylesheet("@copilotkit/react-core/v2/styles.css"),
      "utf8",
    ),
  });
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The action under one row, found by the row's message id. */
const actionIn = (page: Page, rowId: string) =>
  page.locator(`[data-message-id="${rowId}"] [data-testid="make-artifact"]`);

const windows = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("Make this an artifact, under a drawn answer", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of windows)
        test(`a drawn answer is kept as an artifact by asking the Bot, in ${engine}, ${theme}, ${window.width}px`, async () => {
          scene = { runs: [], stored: [...HISTORY] };
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const name = (step: string) =>
            `make-artifact-${step}-${engine}-${theme}-${window.width}`;
          try {
            await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
            // The conversation so far: the packing list it drew, and the plan's card.
            await page.getByText("Packing list").waitFor({ timeout: 15_000 });
            await page
              .locator('[data-slot="artifact-card"]', {
                hasText: "Sintra weekend plan",
              })
              .waitFor({ timeout: 15_000 });

            // The person asks for a budget, and the Bot draws one.
            const box = page.getByRole("textbox", { name: "Message" });
            await box.click();
            await box.fill(ASKED);
            await page.getByRole("button", { name: "Send message" }).click();
            await page.getByText(DRAWN_SAID).waitFor({ timeout: 15_000 });
            await page.getByText("Total $430").waitFor({ timeout: 15_000 });
            await page
              .getByRole("button", { name: "Send message" })
              .waitFor({ timeout: 15_000 });
            await shoot(page, name("1-drawn"));

            // Each drawn answer has the action, the newest in sight; nothing else has one.
            await actionIn(page, "budget-surface").waitFor();
            await expectSettled(() =>
              actionIn(page, "budget-surface").count(),
            ).toBe(1);
            await expectSettled(() =>
              actionIn(page, "packing-surface").count(),
            ).toBe(1);
            await expectSettled(() =>
              actionIn(page, "sintra-answer").count(),
            ).toBe(0);
            await expectSettled(() =>
              actionIn(page, "budget-said").count(),
            ).toBe(0);
            await expectSettled(() =>
              page
                .locator('[data-message-id]:has([data-slot="artifact-card"])')
                .locator('[data-testid="make-artifact"]')
                .count(),
            ).toBe(0);
            await expectSettled(() =>
              page.locator('[data-testid="make-artifact"]').count(),
            ).toBe(2);
            const action = actionIn(page, "budget-surface");
            await expectSettled(() => action.getAttribute("aria-label")).toBe(
              "Make this an artifact",
            );
            await expectSettled(() => action.isVisible()).toBe(true);

            // Pressed: the person's ask goes to the Bot, naming the budget by its title.
            await action.click();
            await page
              .locator('[data-slot="artifact-card"]', {
                hasText: "Weekend trip budget",
              })
              .waitFor({ timeout: 15_000 });
            await page.getByText(MADE_SAID).waitFor({ timeout: 15_000 });
            await page.getByText(ASK).waitFor();
            await shoot(page, name("2-made"));
            expect(scene.runs).toHaveLength(2);
            expect(scene.runs[1]?.messages.at(-1)).toMatchObject({
              role: "user",
              content: ASK,
            });
            // The artifact's card is not a drawn answer: still only the two actions.
            await expectSettled(() =>
              page.locator('[data-testid="make-artifact"]').count(),
            ).toBe(2);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
          } finally {
            await page.close();
          }
        }, 90_000);
});

/**
 * THE ARTIFACT IT MADE OPENS IN THE APP, SIGNED IN, FROM ITS CARD AND FROM A LINK IN THE BOT'S WORDS.
 *
 * David, on OpenBot Cloud in the web app: "Make this an artifact", then the artifact in the chat
 * opened the artifacts host in a new tab, which said he wasn't signed in. Heidi, in OpenBot Desktop:
 * the same link opened Chrome on the same wall. Both are the person's own artifact, in the app
 * where they are signed in, so both open it here: beside the conversation, with no new tab and no
 * request to the artifacts host. The Desktop window runs its own scripts, word for word
 * (desktop/src/windowPageScripts.ts), which send a new-tab link to the system browser unless the
 * app already took the click.
 */
const SURFACES = ["web app", "OpenBot Desktop"] as const;

describe.skipIf(!asked)(
  "the artifact Make this an artifact made opens in the app",
  () => {
    for (const engine of engines)
      for (const surface of SURFACES)
        test(`from its card and from the Bot's link, in ${surface}, ${engine}`, async () => {
          const { desktopPageScripts } = await import(
            "../../desktop/src/windowPageScripts"
          );
          scene = {
            runs: [],
            stored: [...HISTORY],
            made: MADE_LINKED.replace("LINK", `${ARTIFACTS_HOST}/${BUDGET_ID}`),
          };
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const context = await browser.newContext({
            viewport: { width: 1280, height: 900 },
            reducedMotion: "reduce",
          });
          /*
           * Every visit to the artifacts host's page, in this tab or another: none should happen. A
           * page artifact's glimpse frames its content from the host with a signed ticket, as it
           * always has; that frame is not a visit, so it goes where it always went.
           */
          const hostVisits: string[] = [];
          await context.route(`${ARTIFACTS_HOST}/**`, (route) => {
            const request = route.request();
            if (
              !request.isNavigationRequest() ||
              request.frame().parentFrame() !== null
            )
              return route.fallback();
            hostVisits.push(request.url());
            return route.fulfill({
              contentType: "text/html",
              body: "<p>This artifact isn't there, or it hasn't been shared with you.</p>",
            });
          });
          if (surface === "OpenBot Desktop") {
            await context.addInitScript(() => {
              const sent: string[] = [];
              (window as unknown as { systemBrowser: string[] }).systemBrowser =
                sent;
              (
                window as unknown as { __TAURI_INTERNALS__: unknown }
              ).__TAURI_INTERNALS__ = {
                transformCallback: () => 0,
                unregisterCallback: () => {},
                invoke: async (command: string, args?: { url?: unknown }) => {
                  if (command === "plugin:opener|open_url")
                    sent.push(String(args?.url));
                  return null;
                },
              };
            });
            for (const script of desktopPageScripts({ connected: false }))
              await context.addInitScript(script);
          }
          const page = await context.newPage();
          // Any tab opened after this one: a link that left the app.
          const tabs: string[] = [];
          context.on("page", (opened) => tabs.push(opened.url()));
          page.on("pageerror", (error) => console.error(error));
          const systemBrowser = () =>
            page.evaluate(
              () =>
                (window as unknown as { systemBrowser?: string[] })
                  .systemBrowser ?? [],
            );
          const name = (step: string) =>
            `make-artifact-open-${step}-${surface.replace(/ /g, "-")}-${engine}`;
          try {
            await page.goto(`${origin}/channel/${CONVERSATION}`);
            await page.getByText("Packing list").waitFor({ timeout: 15_000 });
            const box = page.getByRole("textbox", { name: "Message" });
            await box.click();
            await box.fill(ASKED);
            await page.getByRole("button", { name: "Send message" }).click();
            await page.getByText("Total $430").waitFor({ timeout: 15_000 });
            await page
              .getByRole("button", { name: "Send message" })
              .waitFor({ timeout: 15_000 });
            await actionIn(page, "budget-surface").click();
            const card = page.locator('[data-slot="artifact-card"]', {
              hasText: "Weekend trip budget",
            });
            await card.waitFor({ timeout: 15_000 });
            const link = page.getByRole("link", { name: "trip budget" });
            await link.waitFor({ timeout: 15_000 });
            await page
              .getByRole("button", { name: "Send message" })
              .waitFor({ timeout: 15_000 });
            await shoot(page, name("1-made"));
            // Still the artifact's own address, for Copy link and a link pasted somewhere else.
            await expectSettled(() => link.getAttribute("href")).toBe(
              `${ARTIFACTS_HOST}/${BUDGET_ID}`,
            );

            // Its card's Open: beside the conversation.
            await card
              .getByRole("button", { name: "Open Weekend trip budget" })
              .click();
            await page.waitForURL(
              (url) => url.searchParams.get("artifact") === BUDGET_ID,
            );
            await shoot(page, name("2-card-opened"));

            // Back to the conversation alone, then the link in the Bot's words: the same.
            await page.goto(`${origin}/channel/${CONVERSATION}`);
            await link.waitFor({ timeout: 15_000 });
            await page
              .getByRole("button", { name: "Send message" })
              .waitFor({ timeout: 15_000 });
            await link.click();
            await page.waitForURL(
              (url) => url.searchParams.get("artifact") === BUDGET_ID,
            );
            await shoot(page, name("3-link-opened"));
            expect(new URL(page.url()).pathname).toBe(
              `/channel/${CONVERSATION}`,
            );
            expect(tabs).toEqual([]);
            expect(hostVisits).toEqual([]);
            expect(await systemBrowser()).toEqual([]);
          } finally {
            await context.close();
          }
        }, 90_000);
  },
);
