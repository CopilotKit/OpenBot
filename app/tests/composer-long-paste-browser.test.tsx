import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A long paste is attached to the message, not typed into the box, in a real browser.
 *
 * Asked for from dogfooding: pasting a long log into the message box dumped all of it into the box,
 * and into the message. Claude.ai, ChatGPT and Claude Code each fold a long paste away instead: an
 * attachment card ("Pasted text"), or a placeholder, that the model still reads in full. ChatGPT's
 * "Show in text field" puts it back in the box to edit.
 *
 * Here the real conversation (`ChannelChat`) and Home's box, in the app's frame, bundled from the
 * fixture beside this file, against a server on this machine that answers as the API, the runtime
 * and the thread's gateway do. The person types, pastes, presses the paste's tile to edit it,
 * removes one, and sends. The paste is a real `paste` event on the box, carrying its text the way a
 * browser's clipboard hands it over.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-long-paste-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as long-paste-<step>-<engine>-<theme>.png.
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
const CONVERSATION = "launch-conversation";
const THREAD = "launch-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

const INTRO = "Here is last night's worker log. Why did job 4812 fail?";
/** A short paste: typed into the box, as it always was. */
const SNIPPET = "ERROR worker-3 job 4812: connection reset by peer";
/** A long paste: 120 lines of a worker's log, about 9,000 characters. */
const LOG = Array.from({ length: 120 }, (_, line) => {
  const minute = String(line % 60).padStart(2, "0");
  const job = 4700 + line;
  return line === 112
    ? `2026-12-08T03:${minute}:07Z ERROR worker-3 job ${job} failed: connection reset by peer (retry 3 of 3)`
    : `2026-12-08T03:${minute}:07Z INFO  worker-${line % 4} job ${job} done in ${40 + (line % 50)}ms, 0 retries`;
}).join("\n");
/** The log's last line, which a box holding the paste would show and one without it would not. */
const LOG_END = LOG.split("\n").at(-1) ?? "";
const ANSWERED =
  "Job 4812 failed after three retries: worker-3 lost its connection.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

type Send = (name: string, payload: unknown) => void;
type Frame = [string | null, string | null, string, string, unknown];
type Run = { id: string; events: unknown[]; over: boolean };

type Scene = {
  /** The person's last message in each run the runtime took. */
  runs: unknown[];
  current: Run | null;
  listeners: Set<Send>;
  stored: unknown[];
  tokens: Set<string>;
  /** Every file uploaded, by its stored id. */
  files: Map<string, { name: string; mimeType: string; text: string }>;
  uploads: string[];
  removals: string[];
};
let scene: Scene;
const freshScene = (): Scene => ({
  runs: [],
  current: null,
  listeners: new Set(),
  stored: [],
  tokens: new Set(),
  files: new Map(),
  uploads: [],
  removals: [],
});

let origin = "";
let minted = 0;
let seq = 0;

/** A fresh join token, as the runtime hands one out on every run, connect and join-token ask. */
const credentials = () => {
  minted += 1;
  const joinToken = `join-token-${minted}`;
  scene.tokens.add(joinToken);
  return {
    threadId: THREAD,
    runId: scene.current?.id ?? null,
    joinToken,
    realtime: {
      clientUrl: `${origin.replace("http", "ws")}/client`,
      topic: `thread:${THREAD}`,
    },
  };
};

function emit(run: Run, fields: Record<string, unknown>) {
  seq += 1;
  const event = {
    ...fields,
    threadId: THREAD,
    runId: run.id,
    run_id: run.id,
    metadata: { cpki_event_id: `event-${seq}`, cpki_event_seq: seq },
  };
  run.events.push(event);
  if (scene.current === run)
    for (const send of scene.listeners) send("ag_ui_event", event);
}

/** A run asked for: it answers at once. */
function start(input: {
  runId: string;
  messages: { id: string; role: string; content?: unknown }[];
}) {
  const person = input.messages.filter((message) => message.role === "user");
  scene.runs.push(person.at(-1)?.content);
  const run: Run = { id: input.runId, events: [], over: false };
  scene.current = run;
  const messageId = `reply-${run.id}`;
  scene.stored = [
    ...person.slice(-1),
    { id: messageId, role: "assistant", content: ANSWERED },
  ];
  setTimeout(() => {
    emit(run, { type: "RUN_STARTED" });
    emit(run, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
    emit(run, { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWERED });
    emit(run, { type: "TEXT_MESSAGE_END", messageId });
    emit(run, { type: "RUN_FINISHED" });
    run.over = true;
    for (const send of scene.listeners)
      send("stream_idle", { latestEventId: `event-${seq}` });
    scene.listeners.clear();
  }, 150);
}

function joined(send: Send, params: Record<string, unknown>) {
  const run = scene.current;
  const mode = params.stream_mode === "run" ? "run" : "connect";
  if (!run) {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
    return;
  }
  for (const event of run.events) send("ag_ui_event", event);
  if (mode === "connect")
    send("replay_complete", { latestEventId: `event-${seq}` });
  if (run.over) {
    send("stream_idle", { latestEventId: `event-${seq}` });
    return;
  }
  scene.listeners.add(send);
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "intelligence",
      intelligence: { wsUrl: `${origin.replace("http", "ws")}/client` },
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    if (!scene.current) return new Response(null, { status: 204 });
    return json(credentials());
  }
  if (path.endsWith("/run")) {
    start(await request.json());
    return json(credentials());
  }
  const upload = path.match(/\/conversations\/([^/]+)\/attachments$/);
  if (upload && request.method === "POST") {
    const file = (await request.formData()).get("file") as File;
    const id = `stored-${scene.files.size + scene.removals.length + 1}`;
    scene.uploads.push(file.name);
    // The server reads text by its bytes, whatever the browser called it.
    scene.files.set(id, {
      name: file.name,
      mimeType: "text/plain",
      text: await file.text(),
    });
    return json(
      {
        id,
        name: file.name,
        mimeType: "text/plain",
        sizeBytes: file.size,
      },
      201,
    );
  }
  const attachment = path.match(/\/attachments\/([^/]+)$/);
  if (attachment) {
    const id = decodeURIComponent(attachment[1] ?? "");
    if (request.method === "DELETE") {
      scene.removals.push(id);
      scene.files.delete(id);
      return new Response(null, { status: 204 });
    }
    const file = scene.files.get(id);
    if (!file) return json({ detail: "No such attachment." }, 404);
    return new Response(file.text, {
      headers: { "content-type": file.mimeType },
    });
  }
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "sam",
        name: "Sam Rivera",
        email: "sam.rivera@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.14",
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
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        ...credentials(),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        runId: scene.current && !scene.current.over ? scene.current.id : null,
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: "succeeded",
        endedAt: new Date().toISOString(),
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "composer-long-paste.fixture.tsx")],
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
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  if (!asked) return;
  scene = freshScene();
  const script = await bundle();
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  // The server and the thread's gateway in one: the page, the API, the runtime, and Phoenix's JSON.
  server = Bun.serve<{ open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
        const token = url.searchParams.get("join_token") ?? "";
        if (!scene.tokens.delete(token))
          return new Response("forbidden", { status: 403 });
        return bun.upgrade(request, { data: { open: true } })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      }
      const path = url.pathname;
      if (path === "/conversation.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(figtree, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = url.searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
    websocket: {
      close(socket) {
        socket.data.open = false;
      },
      message(socket, message) {
        const [joinRef, ref, topic, name, payload] = JSON.parse(
          String(message),
        ) as Frame;
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (name !== "phx_join") return;
        const send: Send = (event, body) => {
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        joined(send, (payload ?? {}) as Record<string, unknown>);
      },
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
});

async function shoot(page: Page, name: string) {
  if (!shots) return;
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `long-paste-${name}.png`) });
}

const box = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label="Message"]');

/**
 * A paste into the box, as the browser delivers one: a `paste` event on the box, with the copied
 * text on its clipboard, the caret at the end of what is typed.
 */
async function paste(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.press("End");
  await page.evaluate((copied) => {
    const editor = document.querySelector(
      '[contenteditable="true"][aria-label="Message"]',
    ) as HTMLElement;
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", copied);
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

/** What the box shows. */
const typed = async (page: Page) => (await box(page).innerText()) ?? "";

/** Send is open once nothing is still uploading. */
async function sendable(page: Page) {
  await page.waitForFunction(
    () =>
      !(
        document.querySelector(
          '[data-slot="composer-send"]',
        ) as HTMLButtonElement | null
      )?.disabled,
  );
}

describe.skipIf(!asked)("a long paste is attached, not typed", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`in a conversation: attached, edited back in the box, removed, and sent whole, in ${engine}, ${theme}`, async () => {
        scene = freshScene();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        const name = `${engine}-${theme}`;
        try {
          await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
          await box(page).waitFor({ timeout: 15_000 });

          // A short paste is typed, as it always was.
          await box(page).click();
          await page.keyboard.type(INTRO);
          await page.keyboard.press("Shift+Enter");
          await paste(page, SNIPPET);
          await page.waitForFunction(
            (snippet) =>
              document
                .querySelector('[contenteditable="true"][aria-label="Message"]')
                ?.textContent?.includes(snippet),
            SNIPPET,
          );
          expect(await page.getByLabel(/^Remove /).count()).toBe(0);

          // A long one is attached: a tile on the strip, and none of it in the box.
          await page.keyboard.press("Shift+Enter");
          await paste(page, LOG);
          await page
            .getByRole("button", { name: "Remove Pasted text.txt" })
            .waitFor();
          await sendable(page);
          await shoot(page, `1-pasted-${name}`);
          expect(await typed(page)).not.toContain(LOG_END);
          expect(await typed(page)).toContain(SNIPPET);
          // The whole of it went up, byte for byte.
          expect(scene.uploads).toEqual(["Pasted text.txt"]);
          expect([...scene.files.values()][0]?.text).toBe(LOG);
          // A screen reader hears where it went.
          expect(
            await page
              .getByRole("status")
              .filter({ hasText: "Pasted text" })
              .count(),
          ).toBe(1);

          // The unsent message is kept over a reload, the paste with it, still able to go back in the box.
          await page.waitForFunction(
            (log) =>
              Object.keys(localStorage).some((key) =>
                (localStorage.getItem(key) ?? "").includes(
                  JSON.stringify(log).slice(1, 200),
                ),
              ),
            LOG,
          );
          await page.reload();
          await page
            .getByRole("button", { name: "Remove Pasted text.txt" })
            .waitFor({ timeout: 15_000 });
          await sendable(page);
          expect(await typed(page)).toContain(SNIPPET);
          expect(scene.uploads).toEqual(["Pasted text.txt"]);

          // Pressing the tile puts it back in the box to edit, and gives its file back.
          await page
            .getByRole("button", {
              name: "Edit Pasted text.txt in the message box",
            })
            .click();
          await page.waitForFunction(
            (end) =>
              document
                .querySelector('[contenteditable="true"][aria-label="Message"]')
                ?.textContent?.includes(end),
            LOG_END,
          );
          expect(
            await page
              .getByRole("button", { name: "Remove Pasted text.txt" })
              .count(),
          ).toBe(0);
          await page.waitForFunction(
            () =>
              (document.activeElement as HTMLElement | null)?.isContentEditable,
          );
          await shoot(page, `2-edited-${name}`);
          expect(scene.removals).toEqual(["stored-1"]);

          // Start again: the question, and the log pasted twice. The second is removed.
          await page.keyboard.press("ControlOrMeta+A");
          await page.keyboard.press("Backspace");
          await page.waitForFunction(
            () =>
              (
                document.querySelector(
                  '[contenteditable="true"][aria-label="Message"]',
                )?.textContent ?? ""
              ).trim() === "",
          );
          await page.keyboard.type(INTRO);
          await paste(page, LOG);
          await page
            .getByRole("button", { name: "Remove Pasted text.txt" })
            .waitFor();
          await paste(page, LOG);
          await page
            .getByRole("button", { name: "Remove Pasted text 2.txt" })
            .waitFor();
          await sendable(page);
          await shoot(page, `3-two-pastes-${name}`);
          await page
            .getByRole("button", { name: "Remove Pasted text 2.txt" })
            .click();
          await page
            .getByRole("button", { name: "Remove Pasted text 2.txt" })
            .waitFor({ state: "detached" });
          expect((await typed(page)).trim()).toBe(INTRO);

          // Sent: the words and the one paste, which the Bot gets whole.
          await page.locator('[data-slot="composer-send"]').click();
          await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
          expect(scene.runs).toHaveLength(1);
          const parts = scene.runs[0] as {
            type: string;
            text?: string;
            metadata?: { attachmentId?: string; filename?: string };
          }[];
          expect(parts.filter((part) => part.type === "text")).toEqual([
            { type: "text", text: INTRO },
          ]);
          const sent = parts.filter((part) => part.type !== "text");
          expect(sent).toHaveLength(1);
          expect(sent[0]?.metadata?.filename).toBe("Pasted text.txt");
          const stored = scene.files.get(sent[0]?.metadata?.attachmentId ?? "");
          expect(stored?.text).toBe(LOG);
          // The sent message shows the paste as its file, not as the text.
          await page.getByText("Pasted text.txt").first().waitFor();
          expect(await page.getByText(LOG_END).count()).toBe(0);
          await shoot(page, `4-sent-${name}`);
        } finally {
          await context.close();
        }
      }, 120_000);

  for (const engine of engines)
    test(`in Home's box, which holds its files until it sends: attached, and sent whole, in ${engine}`, async () => {
      scene = freshScene();
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error(error));
      try {
        await page.goto(`${origin}/home`);
        await box(page).click();
        await page.keyboard.type(INTRO);
        await paste(page, LOG);
        await page
          .getByRole("button", { name: "Remove Pasted text.txt" })
          .waitFor();
        await sendable(page);
        await shoot(page, `5-home-${engine}`);
        expect(await typed(page)).not.toContain(LOG_END);
        // Nothing goes up until the first message makes the conversation.
        expect(scene.uploads).toEqual([]);
        // Kept in this browser over a reload, as Home keeps any file it holds.
        await page.waitForTimeout(300);
        await page.reload();
        await page
          .getByRole("button", {
            name: "Edit Pasted text.txt in the message box",
          })
          .waitFor({ timeout: 15_000 });
        await sendable(page);

        await page.locator('[data-slot="composer-send"]').click();
        await page.waitForFunction(() => window.homeSent !== undefined);
        const sent = await page.evaluate(() => window.homeSent);
        expect(sent?.text.trim()).toBe(INTRO);
        expect(sent?.files).toEqual([{ name: "Pasted text.txt", text: LOG }]);
      } finally {
        await context.close();
      }
    }, 120_000);
});
