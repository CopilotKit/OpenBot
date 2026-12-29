import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import type { ZodType } from "zod";
import type { Bot } from "@/lib/api/generated/model";
import * as computersContract from "../src/lib/api/generated/computers/computers.zod";
import * as hostAccessContract from "../src/lib/api/generated/host-access/host-access.zod";
import * as savedLoginsContract from "../src/lib/api/generated/saved-logins/saved-logins.zod";
import { answerAccountMenu, ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { still } from "./page-still";
import { browserBuild } from "./browser-bundle";

/**
 * The server behind Settings → Vault and Admin → Computers, for the browser tests that press their
 * buttons and look at the screen while the server has not answered yet.
 *
 * It keeps the saved logins, the computers and the folder grants, and a write changes them as the
 * server's would: a deleted login is gone from the next read, a stopped computer reads as not
 * running, a revoked folder as revoked. Every answer about these three is checked against the
 * contract generated from api/openapi.yaml, so a fake that drifted from the real server fails here
 * rather than passing a screen the real one would break.
 *
 * WHEN IT ANSWERS IS THE TEST'S. `write` is awaited before any write is answered, and `read` before
 * any read of the logins, the computers or the folders: by default at once, held with a promise the
 * test resolves, or after a set delay to time a press.
 */

export const asked = process.env.OPENBOT_APP_BROWSER === "1";
export const shots = process.env.OPENBOT_APP_SHOTS;
export const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP_DIR = join(import.meta.dir, "..");
export const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const SAVED_LOGINS_PATH = `${ORGANIZATION}/people/me/saved-logins`;
const COMPUTERS_PATH = `${ORGANIZATION}/computers`;
const HOST_ACCESS_PATH = `${ORGANIZATION}/people/me/host-access`;

export const WIDE = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];
export type Window = { width: number; height: number };

/** A promise the test resolves by hand: an answer held until the test lets it go. */
export function deferred(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export type SavedLoginRow = {
  id: string;
  origin: string;
  username: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
};

export type ComputerRow = {
  id: string;
  computer: string;
  kind: "person" | "bot";
  personId?: string;
  person?: { name: string | null; email: string };
  botId?: string;
  running: boolean;
  startedAt: string | null;
  egress?: string | null;
  updateAvailable?: boolean;
};

export type FolderGrant = {
  id: string;
  botId: string;
  actorId: string;
  displayName: string;
  revoked: boolean;
};

/** A refusal the server sends for one write, as its problem details carry it. */
export type Refusal = { status: number; detail: string };

export type Server = {
  logins: SavedLoginRow[];
  computers: ComputerRow[];
  grants: FolderGrant[];
  bots: Bot[];
  /** Awaited before any write is answered. */
  write: () => Promise<void>;
  /** Awaited before any read of the logins, the computers or the folders is answered. */
  read: () => Promise<void>;
  /** The refusal the next write gets, if any. */
  refuse: Refusal | null;
  /** Each write the server was sent, as `METHOD path`. */
  writes: string[];
  /** Each request these screens made that the server had no answer for. */
  unanswered: string[];
};

export function server(seed: {
  logins?: SavedLoginRow[];
  computers?: ComputerRow[];
  grants?: FolderGrant[];
  bots?: Bot[];
}): Server {
  return {
    logins: seed.logins ?? [],
    computers: seed.computers ?? [],
    grants: seed.grants ?? [],
    bots: seed.bots ?? [],
    write: () => Promise.resolve(),
    read: () => Promise.resolve(),
    refuse: null,
    writes: [],
    unanswered: [],
  };
}

export function bot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: true,
    mine: true,
    withheld: false,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

/** An answer the contract says the operation sends: parsed by it first, so a wrong shape fails. */
function contracted(schema: ZodType, body: unknown): Response {
  return Response.json(schema.parse(body));
}

function refused(refusal: Refusal): Response {
  return Response.json(
    {
      type: "about:blank",
      title: "Refused",
      status: refusal.status,
      detail: refusal.detail,
      code: "CONFLICT",
      category: "conflict",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
    },
    {
      status: refusal.status,
      headers: { "content-type": "application/problem+json" },
    },
  );
}

/** The frame's own reads: who is asking, the deployment, the sidebars' counts. */
function frameAnswer(path: string, edition: "team" | "personal") {
  if (path === DEPLOYMENT_PATH)
    return deploymentResponse({
      edition,
      generativeUi: true,
      builtInBots: true,
      botComputers: true,
    });
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "admin",
      },
      version: "v1.2.12",
    });
  if (path === `${ORGANIZATION}/shared-use-requests`)
    return Response.json({ sharedUseRequests: [], nextCursor: null });
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  if (path === SETUP_CHECKLIST_PATH)
    return setupChecklistResponse({ audience: "admin", rows: [] });
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "owner",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/management`)
    return Response.json(
      {
        type: "https://open.bot/errors/management-unavailable",
        title: "Managed updates aren't available here.",
        status: 404,
        detail: "Managed updates aren't available for this OpenBot.",
        code: "MANAGEMENT_UNAVAILABLE",
        category: "not_found",
        retryable: false,
        requestId: "req_test",
        traceId: "trace_test",
      },
      { status: 404 },
    );
  return undefined;
}

/** What the server answers one request with, once its gate lets it. */
async function answer(
  state: Server,
  method: string,
  url: URL,
  body: unknown,
  edition: "team" | "personal",
): Promise<Response | undefined> {
  const path = url.pathname;
  if (method === "GET") {
    const frame = frameAnswer(path, edition);
    if (frame) return frame;
    if (path === SAVED_LOGINS_PATH) {
      await state.read();
      return contracted(savedLoginsContract.ListSavedLoginsResponse, {
        savedLogins: state.logins,
        passwordManager: true,
        nextCursor: null,
      });
    }
    if (path === COMPUTERS_PATH) {
      await state.read();
      return contracted(computersContract.ListComputersResponse, {
        computers: state.computers,
        isolation: "per-person",
        nextCursor: null,
      });
    }
    if (path === HOST_ACCESS_PATH) {
      await state.read();
      return contracted(hostAccessContract.GetHostAccessResponse, {
        connected: true,
        desktop: true,
        grants: state.grants,
        pending: [],
      });
    }
    return (
      answerBotsList(url.href, { method }, { visible: state.bots }) ??
      answerAccountMenu(method, path)
    );
  }
  state.writes.push(`${method} ${path}`);
  await state.write();
  const refusal = state.refuse;
  if (refusal) {
    state.refuse = null;
    return refused(refusal);
  }
  const login = path.match(/\/people\/me\/saved-logins\/([^/]+)$/);
  if (method === "DELETE" && login) {
    const id = decodeURIComponent(login[1] as string);
    state.logins = state.logins.filter((one) => one.id !== id);
    return new Response(null, { status: 204 });
  }
  const grant = path.match(/\/people\/me\/host-access\/grants\/([^/]+)$/);
  if (method === "DELETE" && grant) {
    const id = decodeURIComponent(grant[1] as string);
    state.grants = state.grants.map((one) =>
      one.id === id ? { ...one, revoked: true } : one,
    );
    return new Response(null, { status: 204 });
  }
  const action = path.match(/\/computers\/(stop|reset|update)$/);
  if (method === "POST" && action) {
    const target = body as { computer: string; botId?: string };
    const named = (row: ComputerRow) =>
      row.computer === target.computer &&
      (target.botId === undefined || row.botId === target.botId);
    const was = state.computers.find(named);
    if (action[1] === "stop") {
      state.computers = state.computers.map((row) =>
        named(row) ? { ...row, running: false, startedAt: null } : row,
      );
      return contracted(computersContract.StopComputerResponse, {
        wasRunning: was?.running ?? false,
      });
    }
    if (action[1] === "update") {
      state.computers = state.computers.map((row) =>
        named(row) ? { ...row, updateAvailable: false } : row,
      );
      return contracted(computersContract.UpdateComputerResponse, {
        updated: was?.updateAvailable === true,
        wasRunning: was?.running ?? false,
      });
    }
    state.computers = state.computers.map((row) =>
      named(row) ? { ...row, running: false, startedAt: null } : row,
    );
    return contracted(computersContract.ResetComputerResponse, {
      cleared: true,
    });
  }
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "answers-at-once-vault-computers.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP_DIR, "node_modules", name),
    join(APP_DIR, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name as string);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name as string).length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", APP_DIR),
  );
  const entry = join(APP_DIR, "src", "styles.css");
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
let script: string | undefined;

export async function launch() {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}

export async function shutDown() {
  for (const browser of browsers.values()) await browser.close();
}

/** Each stylesheet built so far, by the classes it was built for. */
const css = new Map<string, string>();

/** Styles the page for the classes on it now, as the app's build styles it. */
export async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const key = [...new Set(classes)].sort().join(" ");
  let sheet = css.get(key);
  if (!sheet) {
    sheet = await stylesheet(key.split(" "));
    css.set(key, sheet);
  }
  await page.evaluate((content) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = content;
  }, sheet);
}

/** One screen open in one engine, answered by `state`, once `ready` is on it. */
export async function open(
  state: Server,
  {
    engine,
    path,
    ready,
    theme = "light",
    window = WIDE,
    edition = "team",
  }: {
    engine: string;
    path: string;
    ready: string;
    theme?: Theme;
    window?: Window;
    edition?: "team" | "personal";
  },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser || !script) throw new Error(`no ${engine}`);
  const bundled = script;
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const where = url.pathname;
    if (where === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: bundled });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.startsWith("/api/")) {
      const raw = request.postData();
      const response = await answer(
        state,
        request.method(),
        url,
        raw ? JSON.parse(raw) : undefined,
        edition,
      );
      if (!response) state.unanswered.push(`${request.method()} ${where}`);
      // The page may have closed while the answer was held.
      return (
        response
          ? route.fulfill({
              status: response.status,
              contentType:
                response.headers.get("content-type") ?? "application/json",
              body: await response.text(),
            })
          : route.fulfill({ status: 404, json: { detail: "Not found." } })
      ).catch(() => undefined);
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page
    .getByText(ready)
    .first()
    .waitFor()
    .catch(async (error) => {
      console.error(await page.evaluate(() => document.body.innerText));
      throw error;
    });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/**
 * How long a press takes to show on screen: from the click, to the first frame the condition holds
 * in. Run in the page, so it is the time a person waits, not the test's.
 */
export async function pressToVisible(
  page: Page,
  press: string,
  shown: string,
): Promise<number> {
  return page.evaluate(
    ([pressing, showing]) =>
      new Promise<number>((resolve, reject) => {
        const target = document.querySelector(pressing as string);
        if (!(target instanceof HTMLElement))
          return reject(new Error(`nothing at ${pressing}`));
        // biome-ignore lint/security/noGlobalEval: the condition is the test's own, written as code.
        const holds = eval(`() => (${showing})`) as () => boolean;
        const start = performance.now();
        target.click();
        const look = () => {
          if (holds()) resolve(performance.now() - start);
          else if (performance.now() - start > 20_000)
            reject(new Error("never shown"));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    [press, shown],
  );
}

/** A screenshot of the page as it is now, under `name`, when OPENBOT_APP_SHOTS asks for them. */
export async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Whatever the press drew since the page opened, styled as the app's build styles it.
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}
