import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserType,
  Page,
  WebSocketRoute,
} from "playwright-core";
import { compile } from "tailwindcss";
import {
  ARTIFACTS_HOST,
  DASHBOARD_ID,
  DECK_ID,
  PAGE_ID,
  PAGE_MAKING_ID,
  PLAN_ID,
  SHARED_ID,
  SHEET_ID,
  THUMBNAIL_DARK_SHA,
  THUMBNAIL_LIGHT_SHA,
} from "./artifacts-api";
import { ownBrowsersAsked } from "./browser-engines";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The artifact screens, in a real browser: the card a Bot's artifact tool draws in a conversation,
 * the viewer it opens in the panel (versions, source, what changed, restore), the Share dialog, the
 * Download menu, the Artifacts page, an artifact full screen, and the artifacts host's own page for
 * people outside the organization.
 *
 * The app is the real one: the Artifacts page and full screen on the app's real route tree, the
 * artifacts host booted as main.tsx boots it, and the conversation's cards and panel the real
 * components wired as the conversation route wires them. The server is in the page
 * (`artifacts-browser.ts`): the artifacts, sharing and export areas answered by `artifacts-api.ts`,
 * which parses every answer with the generated response schema and every write with its request
 * schema, so it can't drift from the spec without failing here. Sockets are the browser's own,
 * answered by the test.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifacts-screens.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINE=webkit runs Safari's engine instead. With
 * OPENBOT_APP_SHOTS=<dir> every screen is saved as
 * <screen>-<theme>-<width>.png, in light and dark, wide (1440), narrow (700, the panel a sheet) and
 * at a phone's width (390), beside one of the app's own pages (Teams) to compare them with.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 700, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

async function bundle(entry: string): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // An optional map renderer a library loads only when asked to draw a map; not installed.
    external: ["maplibre-gl"],
    plugins: [marksPlugin],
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

let browser: Browser;
const scripts: Record<string, string> = {};
/** A page version's still pictures, by SHA-256, as the server draws them: real JPEGs of the page. */
const pictures = new Map<string, Buffer>();

/** An exported file's bytes, as the server streams them. */
const EXPORTED_PDF = "%PDF-1.7 Q3 launch plan";

/**
 * The server's file downloads, on a real socket. A download leaves the page's own network: the
 * browser fetches it itself, past `page.route`, so a file fulfilled there never arrived (Chromium
 * called the download cancelled, WebKit never started it) while the test still read the name off
 * the link. The browser reaches the app's address through this, as a proxy, and it answers an
 * export's file as `downloadArtifactExport` does.
 */
let files: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  if (!asked) return;
  scripts.app = await bundle("artifacts-app.fixture.tsx");
  scripts.conversation = await bundle("artifacts-conversation.fixture.tsx");
  files = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      /\/exports\/[^/]+\/file$/.test(new URL(request.url).pathname)
        ? new Response(EXPORTED_PDF, {
            headers: {
              "content-type": "application/pdf",
              "content-disposition":
                'attachment; filename="Q3 launch plan.pdf"',
              "cache-control": "private, no-store",
              "x-content-type-options": "nosniff",
            },
          })
        : new Response("", { status: 404 }),
  });
  const proxy = { server: `http://127.0.0.1:${files.port}` };
  const playwright = await import("playwright-core");
  const chromium: BrowserType = playwright.chromium;
  // OPENBOT_APP_ENGINE=webkit: Safari's engine. The CI job installs full Chromium without the
  // headless shell.
  browser =
    process.env.OPENBOT_APP_ENGINE === "webkit"
      ? await playwright.webkit.launch({ proxy })
      : await chromium.launch({ channel: "chromium", proxy });
  // The page in light and dark, drawn at 1280 by 720 as the server's renderer draws it.
  for (const [sha, html] of [
    [THUMBNAIL_LIGHT_SHA, PAGE_CONTENT],
    [THUMBNAIL_DARK_SHA, PAGE_CONTENT_DARK],
  ] as const) {
    const drawing = await browser.newPage({
      viewport: { width: 1280, height: 720 },
    });
    await drawing.setContent(html);
    pictures.set(sha, await drawing.screenshot({ type: "jpeg", quality: 80 }));
    await drawing.close();
  }
}, 180_000);

afterAll(async () => {
  await browser?.close();
  files?.stop(true);
});

/** What a sandboxed page artifact's content looks like when the artifacts host serves it. */
const PAGE_CONTENT = `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:system-ui;margin:0;padding:24px;background:#fff;color:#111"><h1 style="margin:0 0 8px">Pricing</h1><p>Seats × price, as a page a Bot built.</p></body></html>`;
/** The same page as the bridge draws it when the app is dark: the server's dark picture of it. */
const PAGE_CONTENT_DARK = PAGE_CONTENT.replace(
  "background:#fff;color:#111",
  "background:#0e131b;color:#f2f4f7",
);

type Opened = {
  page: Page;
  /** The artifact sockets the page opened, by artifact id. */
  sockets: Map<string, WebSocketRoute>;
};

/**
 * One page of the app: the conversation stand-in or the real app (`entry`), at `path` on the app's
 * address or on the artifacts host (`host`), in a theme and a window, with the server's setup in
 * `query`.
 */
async function open(options: {
  entry: "app" | "conversation";
  path: string;
  theme: Theme;
  window: Window;
  host?: boolean;
  /**
   * The artifacts host's mark without the organization, as the server serves it to somebody who
   * may not see the artifact yet.
   */
  unnamed?: boolean;
  /** Inside the OpenBot Desktop window (`installDesktopWindow`). */
  desktop?: boolean;
  ready: (page: Page) => Promise<unknown>;
}): Promise<Opened> {
  const page = await browser.newPage({
    viewport: options.window,
    colorScheme: options.theme,
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  page.on("pageerror", (error) => console.error(error));
  if (options.desktop) await page.addInitScript(installDesktopWindow);
  const inter = join(packageDir("@fontsource-variable/figtree"), "files");
  const script = scripts[options.entry] as string;
  const html = (meta: string) =>
    `<!doctype html><html lang="en" class="${options.theme}" style="color-scheme: ${options.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${meta}</head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`;
  const serve =
    (meta: string) => async (route: import("playwright-core").Route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === "/screens.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      // OpenBot's mark, which the bundle names by a file of its own.
      if (/openbot-logo.*\.png$/.test(path))
        return route.fulfill({
          path: join(APP, "src", "assets", "openbot-logo.png"),
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return route.fulfill({ path: font });
      // A file the Download menu hands the browser to save: the export's own address, which
      // the browser fetches itself, from the real server (`files`).
      if (/\/exports\/[^/]+\/file$/.test(path)) return route.continue();
      // A page version's still picture, through the artifact's asset route.
      const asset = /\/artifacts\/[^/]+\/assets\/([0-9a-f]{64})$/.exec(path);
      if (asset) {
        const picture = pictures.get(asset[1] as string);
        return picture
          ? route.fulfill({
              status: 200,
              body: picture,
              headers: { "content-type": "image/jpeg" },
            })
          : route.fulfill({ status: 404, body: "" });
      }
      // A page artifact's content, as the artifacts host serves it: sandboxed, whatever frames it.
      if (/\/content$/.test(path))
        return route.fulfill({
          status: 200,
          body: PAGE_CONTENT,
          headers: {
            "content-type": "text/html",
            "content-security-policy":
              "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'",
          },
        });
      return route.fulfill({ contentType: "text/html", body: html(meta) });
    };
  await page.route(`${ORIGIN}/**`, serve(""));
  await page.route(
    `${ARTIFACTS_HOST}/**`,
    serve(
      options.unnamed
        ? '<meta name="openbot:surface" content="artifact-viewer">'
        : '<meta name="openbot:surface" content="artifact-viewer" data-organization="default">',
    ),
  );
  const sockets = new Map<string, WebSocketRoute>();
  await page.routeWebSocket(/.*/, (socket) => {
    const found = /\/artifacts\/([^/]+)\/events/.exec(socket.url());
    if (found) sockets.set(decodeURIComponent(found[1] as string), socket);
  });
  await page.goto(`${options.host ? ARTIFACTS_HOST : ORIGIN}${options.path}`);
  await options.ready(page);
  await restyle(page);
  return { page, sockets };
}

/**
 * THE OPENBOT DESKTOP WINDOW, AS THE PAGE SEES IT, for the page's downloads: Tauri's
 * `__TAURI_INTERNALS__`, answering `show_download` as the desktop does once it has shown the file,
 * and refusing every other command as a desktop app without it does (tauri/src/ipc/authority.rs),
 * which every caller in the app already copes with. Every call is kept in `window.desktopCalls`.
 * Run in the page before it loads, so it is serialised whole.
 */
function installDesktopWindow() {
  const calls: { command: string; args?: unknown }[] = [];
  (window as unknown as { desktopCalls: typeof calls }).desktopCalls = calls;
  let callbacks = 0;
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
    {
      transformCallback: () => {
        callbacks += 1;
        return callbacks;
      },
      unregisterCallback: () => {},
      invoke: async (command: string, args?: unknown) => {
        calls.push({ command, args });
        if (command === "plugin:openbot-desktop|show_download") return null;
        const name = command.split("|").pop();
        throw `openbot-desktop.${name} not allowed. Command not found`;
      },
    };
}

/** What OpenBot Desktop dispatches once a download ends (`downloads::tell_script`). */
function desktopSaid(
  page: Page,
  detail: {
    id: number;
    fileName: string;
    folder: string;
    saved: boolean;
    system: string;
  },
) {
  return page.evaluate(
    (told) =>
      window.dispatchEvent(
        new CustomEvent("openbot:download", { detail: told, cancelable: true }),
      ),
    detail,
  );
}

/** The arguments of each call the page made to one of the desktop's commands. */
function desktopCalls(page: Page, command: string) {
  return page.evaluate(
    (name) =>
      (
        window as unknown as {
          desktopCalls: { command: string; args?: unknown }[];
        }
      ).desktopCalls
        .filter((call) => call.command === `plugin:openbot-desktop|${name}`)
        .map((call) => call.args),
    command,
  );
}

/** Styles what the page draws now: a press drew things the last stylesheet was not built for. */
async function restyle(page: Page) {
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

/** What a person would see wrong: sideways scroll, a control cut off, a dialog off the screen. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== "hidden" &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const dialog = document.querySelector("[data-slot=dialog-content]");
    const scope: Element = dialog ?? document.body;
    const cut = [
      ...scope.querySelectorAll(
        "button, a, input, [role=combobox], [role=switch], [role=tab]",
      ),
    ]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      // Inside a scroller that scrolls sideways on purpose (a table, the code), a control past the
      // edge is reached by scrolling it.
      .filter((control) => !control.closest(".overflow-x-auto"))
      // The detail panel, closed: folded to no width and clipped, so nothing in it is on screen.
      .filter(
        (control) =>
          (control
            .closest("[data-slot=detail-pane]")
            ?.parentElement?.getBoundingClientRect().width ?? 1) > 0,
      )
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    const box = dialog?.getBoundingClientRect();
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      dialogInside: box
        ? inside(box) && box.top >= 0 && box.bottom <= innerHeight + 0.5
        : true,
    };
  });
}

const HOLDS = { sideways: false, cut: [], dialogInside: true };

async function unanswered(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.unanswered.filter(
      (line) => line.startsWith("SPEC") || line.startsWith("REFUSED"),
    ),
  );
}

async function asks(page: Page) {
  return page.evaluate(() =>
    window.artifactsServer.asked.map((one) => ({
      method: one.method,
      path: one.path,
      ifMatch: one.headers["if-match"],
      key: one.headers["idempotency-key"],
      body: one.body,
    })),
  );
}

const conversation = (query = "") => `/channel/launch${query}`;
/** Inside the open viewer, not a glimpse of the same artifact in a card or a tile. */
const inViewer = (page: Page) => page.locator("[data-slot=artifact-viewer]");
const cardsReady = (page: Page) =>
  page.getByRole("button", { name: "Open Pricing calculator" }).waitFor();

/* ------------------------------------------------------------------------------------- The flows */

describe.skipIf(!asked)("artifacts in a conversation", () => {
  test("a card opens its version in the panel; step, compare and restore", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "light",
      window: WIDE,
      ready: cardsReady,
    });
    try {
      // Each card is pinned to the version its turn made, and says when the artifact moved on.
      const cards = page.locator("[data-slot=artifact-card]");
      await expect(cards.nth(0).textContent()).resolves.toContain(
        "Document · v1",
      );
      await expect(cards.nth(1).textContent()).resolves.toContain(
        "Document · v2",
      );
      // What changed, in full, on its own line.
      await cards
        .nth(1)
        .locator("[data-slot=artifact-card-note]", {
          hasText: "Added the risks",
        })
        .waitFor();
      await cards
        .nth(1)
        .getByText("Updated since. v3 is the newest.")
        .waitFor();

      await cards
        .nth(1)
        .getByRole("button", { name: "Open Q3 launch plan" })
        .click();
      await page.getByText("You're looking at v2. The newest is v3.").waitFor();
      const url = new URL(page.url());
      expect(url.searchParams.get("artifact")).toBe(PLAN_ID);
      expect(url.searchParams.get("artifactVersion")).toBe("2");
      // The version on screen, by who made it: a Bot for the person looking.
      await page.getByText("Researcher for you").first().waitFor();
      await page.getByRole("heading", { name: "Risks" }).waitFor();
      await restyle(page);
      await shoot(page, "flow-panel-older-version");

      // Back to the first version, which has nothing earlier to compare.
      await page.getByRole("button", { name: "Previous version" }).click();
      await page.getByRole("button", { name: /Version 1 of 3/ }).waitFor();
      await page.getByRole("tab", { name: "Changes" }).click();
      await page.getByText("This is the first version").waitFor();
      // Forward again: v2 against v1 adds the risks.
      await page.getByRole("button", { name: "Next version" }).click();
      await page
        .locator("[data-change=add]", { hasText: "## Risks" })
        .waitFor();
      await restyle(page);
      await shoot(page, "flow-panel-changes");

      // Restore v2 as the newest, built on v3 as current (If-Match "3").
      await page.getByRole("button", { name: "Restore v2" }).click();
      await page.getByText("Restored v2 as v4").waitFor();
      await page.getByRole("button", { name: /Version 4 of 4/ }).waitFor();
      expect(await page.getByText("You're looking at").count()).toBe(0);
      // FOUND IN THE END-TO-END RUN: the line under the stepper said "Restored v2 · Restored version
      // 2". The restore is said once.
      const line = await inViewer(page)
        .locator("[data-slot=artifact-version-bar] p")
        .textContent();
      expect(line).toContain("Restored version 2");
      expect(line).not.toContain("Restored v2");
      const restore = (await asks(page)).find((one) =>
        one.path.endsWith("/versions/2/restore"),
      );
      expect(restore).toMatchObject({ method: "POST", ifMatch: '"3"' });
      expect(restore?.key).toBeTruthy();
      expect(
        await page.evaluate(
          (id) =>
            window.artifactsServer.store.get(id)?.versions.at(-1)?.restoredFrom,
          PLAN_ID,
        ),
      ).toBe(2);
      // The card stays pinned to its own version, and now says v4 is the newest.
      await cards
        .nth(1)
        .getByText("Updated since. v4 is the newest.")
        .waitFor();
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("Share: audience, a request answered, roles, a team, an outside invite, someone removed", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByRole("button", { name: "Share" }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Share" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Copy link" }).waitFor();
      await restyle(page);
      await shoot(page, "flow-share-dialog");
      const stored = () =>
        page.evaluate((id) => {
          const one = window.artifactsServer.store.get(id);
          return {
            visibility: one?.visibility,
            people: one?.people.map(
              (grant) => `${grant.person.id}:${grant.role}`,
            ),
            teams: one?.teams.map((team) => `${team.id}:${team.role}`),
            invites: one?.invites.map((invite) => invite.email),
            requests: one?.requests.length,
          };
        }, PLAN_ID);

      await dialog.getByRole("combobox", { name: "Who can open it" }).click();
      await page
        .getByRole("option", { name: "Everyone in the organization" })
        .click();
      await dialog
        .getByText("Everyone in the organization can view it.")
        .waitFor();

      // Priya asked for access: shared with her as she asked.
      await dialog
        .getByRole("button", { name: "Share with Priya Nair" })
        .click();
      await dialog
        .getByRole("combobox", { name: "Role for Priya Nair" })
        .waitFor();

      const samsRole = dialog.getByRole("combobox", {
        name: "Role for Sam Ortiz",
      });
      await samsRole.click();
      await page.getByRole("option", { name: "Viewer" }).click();
      // The dialog greys out its controls while a change saves. Sam's role reads Viewer only once
      // the server's answer is drawn, so from here they only turn back on, which a press waits for.
      // Pressed straight after the choice, "Add a team" raced the save on a loaded runner:
      // Playwright found it enabled, the save then greyed it out, and the press landed on a disabled
      // button, which takes no mouse events. The list never opened, and "Finance" never came.
      await samsRole.filter({ hasText: "Viewer" }).waitFor();

      await dialog.getByRole("combobox", { name: "Add a team" }).click();
      await page.getByRole("option", { name: "Finance" }).click();
      await dialog.getByText("Team, 12 people").waitFor();

      await dialog
        .getByRole("textbox", { name: "Email address to invite" })
        .fill("jo@partner.example");
      await dialog.getByRole("button", { name: "Invite", exact: true }).click();
      await dialog.getByText("jo@partner.example").first().waitFor();

      await dialog.getByRole("button", { name: "Remove Sam Ortiz" }).click();
      await dialog
        .getByRole("combobox", { name: "Role for Sam Ortiz" })
        .waitFor({ state: "detached" });

      expect(await stored()).toEqual({
        visibility: "organization",
        people: ["priya:viewer"],
        teams: ["team_sales:viewer", "team_finance:viewer"],
        invites: ["jo@partner.example", "alex@partner.example"],
        requests: 0,
      });
      await restyle(page);
      await shoot(page, "flow-share-dialog-after");
      expect(await measured(page)).toEqual(HOLDS);
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("Share, where an admin turned public links and outside invites off", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?policy=off&artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByRole("button", { name: "Share" }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Share" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("An admin turned off public links.").waitFor();
      await restyle(page);
      await dialog
        .getByText(
          "An admin turned off invitations to people outside the organization.",
        )
        .waitFor();
      expect(
        await dialog
          .getByRole("textbox", { name: "Email address to invite" })
          .count(),
      ).toBe(0);
      // The invitation sent before is still listed, to be taken back.
      await dialog.getByText("alex@partner.example").waitFor();
      await dialog.getByRole("combobox", { name: "Who can open it" }).click();
      const anyone = page.getByRole("option", { name: "Anyone with the link" });
      expect(await anyone.getAttribute("aria-disabled")).toBe("true");
      await page.keyboard.press("Escape");
      await restyle(page);
      await shoot(page, "flow-share-policy-off");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Download makes the file on the server and saves it when ready", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Download", exact: true }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Download", exact: true }).click();
      await page.getByRole("menuitem", { name: "Word" }).waitFor();
      await restyle(page);
      await shoot(page, "flow-download-menu");
      const saved = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "PDF" }).click();
      const download = await saved;
      expect(download.suggestedFilename()).toBe("Q3 launch plan.pdf");
      // The file itself arrived, not only its name.
      expect(await download.failure()).toBeNull();
      expect(readFileSync(await download.path(), "utf8")).toBe(EXPORTED_PDF);
      const exported = (await asks(page)).filter((one) =>
        one.path.includes("/exports"),
      );
      expect(exported[0]).toMatchObject({
        method: "POST",
        body: { format: "pdf", version: 3 },
      });
      // Read until the server said it was ready.
      expect(
        exported.filter((one) => one.method === "GET").length,
      ).toBeGreaterThanOrEqual(2);
      // Handed to the browser, the file is the browser's to show: the spinner stops, and the
      // menu can be opened again.
      await page
        .getByRole("button", { name: "Download", exact: true })
        .waitFor();
      expect(
        await page.getByRole("button", { name: "Making the file" }).count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * Seen on 2026-12-02 in OpenBot Desktop 1.2.8, connected to OpenBot Cloud: "click download on any
   * options, spinner spins, nothing happens… oh wait, they DID download to my downloads folder…
   * but it was silent". The window has no downloads of its own; once it has saved the file it now
   * says so on the page (`openbot:download`, desktop/src-tauri/src/downloads.rs, whose real window
   * is tested in window_e2e_tests.rs), and the page says where the file went.
   */
  test("in OpenBot Desktop, a download says where the file went and shows it in Finder", async () => {
    const { page } = await open({
      entry: "app",
      path: `/artifacts?artifact=${PLAN_ID}`,
      theme: "light",
      window: WIDE,
      desktop: true,
      ready: (one) =>
        one.getByRole("button", { name: "Download", exact: true }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "Download", exact: true }).click();
      const saved = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "PDF" }).click();
      const download = await saved;
      expect(await download.failure()).toBeNull();
      // As OpenBot Desktop does once the file is in Downloads (`downloads::tell_script`).
      await desktopSaid(page, {
        id: 7,
        fileName: download.suggestedFilename(),
        folder: "Downloads",
        saved: true,
        system: "macos",
      });
      await page.getByText("Downloaded Q3 launch plan.pdf").waitFor();
      await page.getByText("It's in your Downloads folder.").waitFor();
      // The spinner stopped.
      await page
        .getByRole("button", { name: "Download", exact: true })
        .waitFor();
      expect(
        await page.getByRole("button", { name: "Making the file" }).count(),
      ).toBe(0);
      await restyle(page);
      await shoot(page, "flow-download-desktop-saved");
      await page.getByRole("button", { name: "Show in Finder" }).click();
      await page.waitForFunction(() =>
        (
          window as unknown as { desktopCalls: { command: string }[] }
        ).desktopCalls.some(
          (call) => call.command === "plugin:openbot-desktop|show_download",
        ),
      );
      expect(await desktopCalls(page, "show_download")).toEqual([{ id: 7 }]);

      // A file the window couldn't save is said, never dropped.
      await desktopSaid(page, {
        id: 8,
        fileName: "Q3 launch plan.pdf",
        folder: "Downloads",
        saved: false,
        system: "macos",
      });
      await page.getByText("Couldn't download Q3 launch plan.pdf").waitFor();
      await restyle(page);
      await shoot(page, "flow-download-desktop-failed");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an open artifact closes when the person's access ends", async () => {
    const { page, sockets } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PLAN_ID}`),
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByRole("button", { name: "Share" }).waitFor(),
    });
    try {
      const socket = sockets.get(PLAN_ID);
      expect(socket).toBeDefined();
      socket?.send(
        JSON.stringify({
          artifactId: PLAN_ID,
          organizationId: "default",
          reason: "unshared",
        }),
      );
      await page
        .getByText("This artifact isn't shared with you any more.")
        .waitFor();
      expect(await page.getByRole("button", { name: "Share" }).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.skipIf(!asked)("the Artifacts page and full screen", () => {
  test("lists, narrows, opens full page, pins", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      const tiles = page.locator("[data-slot=artifact-tile]");
      expect(await tiles.count()).toBe(9);
      // The sidebar's Artifacts row is the current page, under Conversations.
      await page.getByRole("link", { name: "Artifacts" }).first().waitFor();

      await page.getByRole("button", { name: "Shared with me" }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-slot=artifact-tile]").length === 1,
      );
      await tiles
        .getByRole("button", { name: "EMEA renewals review" })
        .waitFor();

      await page.getByRole("button", { name: "All", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Search artifacts" })
        .fill("plan");
      // The search reaches the address after its pause, then narrows the list. Waited for in that
      // order: "Shared with me" left one tile on screen a moment ago, which isn't the search's.
      await page.waitForFunction(
        () => new URL(window.location.href).searchParams.get("q") === "plan",
      );
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-slot=artifact-tile]").length === 1,
      );
      expect(new URL(page.url()).searchParams.get("q")).toBe("plan");
      await page.getByRole("textbox", { name: "Search artifacts" }).fill("zzz");
      await page.getByText("No matches").waitFor();
      await page.getByRole("textbox", { name: "Search artifacts" }).fill("");

      await page.getByRole("combobox", { name: "Kind" }).click();
      await page.getByRole("option", { name: "Dashboard" }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll("[data-slot=artifact-tile]").length === 1,
      );
      await page.getByRole("button", { name: "List" }).click();
      await page.getByRole("button", { name: /Pipeline dashboard/ }).click();
      await page.getByRole("tab", { name: "Preview" }).waitFor();
      // The viewer's classes came after the page's stylesheet was made: make it again.
      await restyle(page);
      await inViewer(page).getByText("Deals by stage").first().waitFor();
      expect(new URL(page.url()).searchParams.get("artifact")).toBe(
        DASHBOARD_ID,
      );

      // Pinned from the viewer's menu: it joins the Pinned list, back on the page.
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Pin" }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Back to Artifacts" }).click();
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      await page.getByRole("combobox", { name: "Kind" }).click();
      await page.getByRole("option", { name: "Every kind" }).click();
      await page.getByRole("button", { name: "Pinned", exact: true }).click();
      await page.getByRole("button", { name: /Pipeline dashboard/ }).waitFor();
      await page.getByRole("button", { name: /Q3 launch plan/ }).waitFor();
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  /*
   * FOUND IN THE END-TO-END RUN. A document's text, a deck's slide, a dashboard's cards and a sheet's
   * table were drawn hard against the panel's left and right edges, with no gutter, unlike the
   * toolbar and the tabs above them.
   */
  test("typed content sits inside the viewer with room around it, not against its edges", async () => {
    for (const [id, text] of [
      [DASHBOARD_ID, "Deals by stage"],
      [PLAN_ID, "Q3 launch plan"],
    ] as const) {
      const { page } = await open({
        entry: "conversation",
        path: conversation(`?artifact=${id}`),
        theme: "light",
        window: WIDE,
        ready: (one) => inViewer(one).getByText(text).first().waitFor(),
      });
      try {
        const inset = await page.evaluate(() => {
          const viewer = document
            .querySelector("[data-slot=artifact-viewer]")
            ?.getBoundingClientRect();
          const content = document
            .querySelector(
              "[data-slot=artifact-viewer] :is([data-slot=artifact-document],[data-slot=artifact-dashboard])",
            )
            ?.getBoundingClientRect();
          if (!viewer || !content) return null;
          return {
            left: content.left - viewer.left,
            right: viewer.right - content.right,
          };
        });
        expect(inset).not.toBeNull();
        expect(inset?.left ?? 0).toBeGreaterThanOrEqual(12);
        expect(inset?.right ?? 0).toBeGreaterThanOrEqual(12);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /*
   * FOUND IN THE SECOND END-TO-END RUN. Full screen and wide, the comments sit in a column beside
   * the artifact. A deck (each slide drawn at its own size, then scaled) or a wide sheet made the
   * artifact's side of that row as wide as what it held, so the slide ran past the window and the
   * comments column was pushed off screen.
   */
  test("full screen and wide, a deck or a sheet leaves the comments on screen beside it", async () => {
    for (const id of [DECK_ID, SHEET_ID]) {
      const { page } = await open({
        entry: "app",
        path: `/artifacts/${id}`,
        theme: "light",
        window: WIDE,
        ready: (one) =>
          one
            .getByRole("complementary", {
              name: "Comments beside the artifact",
            })
            .waitFor(),
      });
      try {
        // The deck's slide is measured and scaled after it is drawn: let it settle.
        await still(page);
        const placed = await page.evaluate(() => {
          const aside = document
            .querySelector('[aria-label="Comments beside the artifact"]')
            ?.getBoundingClientRect();
          const viewer = document
            .querySelector("[data-slot=artifact-viewer]")
            ?.getBoundingClientRect();
          return {
            asideLeft: aside?.left ?? Number.NaN,
            asideRight: aside?.right ?? Number.NaN,
            viewerRight: viewer?.right ?? Number.NaN,
            width: innerWidth,
          };
        });
        expect(placed.asideRight).toBeLessThanOrEqual(placed.width + 0.5);
        expect(placed.asideLeft).toBeLessThan(placed.width - 300);
        expect(placed.viewerRight).toBeLessThanOrEqual(placed.width + 0.5);
        expect(await measured(page)).toEqual(HOLDS);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /*
   * FOUND IN THE SECOND END-TO-END RUN. An owner had no way to delete an artifact in the app: the
   * record said canDelete and the API deleted, but no screen offered it.
   */
  test("the owner deletes an artifact from the viewer's menu, after saying so; somebody else's offers no Delete", async () => {
    const { page } = await open({
      entry: "app",
      path: `/artifacts?artifact=${PLAN_ID}`,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "More actions" }).waitFor(),
    });
    try {
      const tiles = page.locator("[data-slot=artifact-tile]");
      // However many the list holds (the fixtures grow), Delete takes exactly one away. The list is
      // there under the open artifact, hidden.
      await tiles.first().waitFor({ state: "attached" });
      const before = await tiles.count();
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      const dialog = page.getByRole("dialog", {
        name: /^Delete .Q3 launch plan.\?$/,
      });
      await dialog.waitFor();
      await restyle(page);
      expect(await measured(page)).toEqual(HOLDS);
      await shoot(page, "artifact-delete-confirm-light-1440");
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      // The artifact closes, and the list shows, without it.
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      await page.getByText("Deleted “Q3 launch plan”").waitFor();
      await page.waitForFunction(
        (left) =>
          document.querySelectorAll("[data-slot=artifact-tile]").length ===
          left,
        before - 1,
      );
      expect(await tiles.count()).toBe(before - 1);
      const deletes = (await asks(page)).filter(
        (one) => one.method === "DELETE",
      );
      expect(deletes.map((one) => one.path)).toEqual([
        `/api/v2/organizations/default/artifacts/${PLAN_ID}`,
      ]);
      expect(deletes[0]?.key).toBeTruthy();
      // Somebody else's artifact: no Delete in its menu.
      await page.goto(`${ORIGIN}/artifacts?artifact=${SHARED_ID}`);
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Pin" }).waitFor();
      expect(await page.getByRole("menuitem", { name: "Delete" }).count()).toBe(
        0,
      );
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * FROM THE SCREEN-BY-SCREEN AUDIT. The gallery held two cards a row in the prose column, with
   * empty space on both sides, and an artifact opened in a 560px panel, as a sheet over a dimmed page
   * on a narrower window, under three rows of controls.
   */
  test("three cards a row; an artifact opens full page under one header row, and Back finds the list as it was", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      const columns = () =>
        page.evaluate(() => {
          const tops = [
            ...document.querySelectorAll("[data-slot=artifact-tile]"),
          ].map((tile) => Math.round(tile.getBoundingClientRect().top));
          return tops.filter((top) => top === tops[0]).length;
        });
      expect(await columns()).toBe(3);
      await page.setViewportSize(NARROW);
      await page.waitForFunction(
        () =>
          document
            .querySelectorAll("[data-slot=artifact-tile]")[1]
            ?.getBoundingClientRect().top ===
          document
            .querySelectorAll("[data-slot=artifact-tile]")[0]
            ?.getBoundingClientRect().top,
      );
      expect(await columns()).toBe(2);
      await page.setViewportSize(PHONE);
      await page.waitForFunction(
        () =>
          (document
            .querySelectorAll("[data-slot=artifact-tile]")[1]
            ?.getBoundingClientRect().top ?? 0) >
          (document
            .querySelectorAll("[data-slot=artifact-tile]")[0]
            ?.getBoundingClientRect().top ?? 0),
      );
      expect(await columns()).toBe(1);
      // Short enough that the list scrolls.
      await page.setViewportSize({ width: WIDE.width, height: 600 });

      // Scrolled down the list, a tile in the last row opens: one of the person's own, so Share is there.
      const last = page
        .locator("[data-slot=artifact-tile]")
        .filter({ hasText: "Launch countdown" });
      await last.scrollIntoViewIfNeeded();
      const scroller = () =>
        page.evaluate(() => {
          let element = document.querySelector(
            "[data-slot=artifact-tile]",
          )?.parentElement;
          while (element && getComputedStyle(element).overflowY !== "auto")
            element = element.parentElement;
          return element?.scrollTop ?? -1;
        });
      const scrolled = await scroller();
      expect(scrolled).toBeGreaterThan(0);
      const title = "Launch countdown";
      await last.getByRole("button").click();
      await page.getByRole("tab", { name: "Preview" }).waitFor();
      await restyle(page);

      // Full page: the main pane, edge to edge, with the sidebar beside it as it was.
      const placed = await page.evaluate(() => {
        const full = document
          .querySelector("[data-slot=artifact-full-page]")
          ?.getBoundingClientRect();
        const pane = document
          .querySelector("[data-slot=artifact-full-page]")
          ?.parentElement?.getBoundingClientRect();
        const header = document
          .querySelector("[data-slot=artifact-viewer-header]")
          ?.getBoundingClientRect();
        return {
          full: full && pane ? full.width === pane.width : false,
          header: header?.height ?? 0,
          sidebar: [...document.querySelectorAll("[data-sidebar=sidebar]")]
            .length,
        };
      });
      expect(placed.full).toBe(true);
      expect(placed.header).toBeGreaterThan(0);
      expect(placed.header).toBeLessThanOrEqual(48);
      expect(placed.sidebar).toBeGreaterThan(0);
      // One row: the title, the tabs, the version and Share, each named for a screen reader.
      const header = page.locator("[data-slot=artifact-viewer-header]");
      await header.getByRole("heading", { name: title, level: 1 }).waitFor();
      await header.getByRole("tablist").waitFor();
      await header.getByRole("button", { name: /Choose a version/ }).waitFor();
      await header.getByRole("button", { name: "Share" }).waitFor();
      await header.getByRole("button", { name: "More actions" }).waitFor();
      // The tabs work from the keyboard.
      await header.getByRole("tab", { name: "Preview" }).focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      await page
        .getByRole("tab", { name: /Source|Code/, selected: true })
        .waitFor();
      expect(await measured(page)).toEqual(HOLDS);

      // Back: the list, scrolled where it was, with focus on the tile that opened it.
      await page.getByRole("button", { name: "Back to Artifacts" }).click();
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      expect(await scroller()).toBe(scrolled);
      // Focus moves once the list is drawn again, a moment after the address changes: read the
      // moment the address changed, it was still on Back.
      await page.waitForFunction(
        () =>
          document.activeElement
            ?.closest("[data-slot=artifact-tile]")
            ?.textContent?.includes("Launch countdown") ?? false,
        undefined,
        { timeout: 5_000 },
      );
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("a link to an artifact still opens it, full page; Back leads to the list", async () => {
    for (const path of [
      `/artifacts?artifact=${PLAN_ID}`,
      `/artifacts/${PLAN_ID}`,
    ]) {
      const { page } = await open({
        entry: "app",
        path,
        theme: "light",
        window: WIDE,
        ready: (one) =>
          one
            .getByRole("heading", { name: "Q3 launch plan", level: 1 })
            .first()
            .waitFor(),
      });
      try {
        await page.getByRole("button", { name: "More actions" }).waitFor();
        await page
          .getByRole("link", { name: "Back to Artifacts" })
          .or(page.getByRole("button", { name: "Back to Artifacts" }))
          .click();
        await page
          .getByRole("button", { name: "Pricing calculator" })
          .waitFor();
        const url = new URL(page.url());
        expect(url.pathname).toBe("/artifacts");
        expect(url.searchParams.get("artifact")).toBeNull();
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /*
   * FROM THE DESIGN REVIEW. On a narrow window the panel was a sheet, and Escape closed it. Full
   * page, Escape still closes the artifact, unless a menu or a field has it.
   */
  test("Escape closes the artifact, after closing a menu over it first", async () => {
    const { page } = await open({
      entry: "app",
      path: `/artifacts?artifact=${PLAN_ID}`,
      theme: "light",
      window: NARROW,
      ready: (one) =>
        one.getByRole("button", { name: "More actions" }).waitFor(),
    });
    try {
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menu").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.get("artifact")).toBe(PLAN_ID);
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => new URL(location.href).searchParams.get("artifact") === null,
      );
      await page.getByRole("button", { name: "Pricing calculator" }).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  test("opened full screen from a conversation, Back says Back and goes back there", async () => {
    const { page } = await open({
      entry: "app",
      path: "/artifacts",
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    });
    try {
      // As the panel's Open full screen navigates: with the state that says where it came from.
      await page.evaluate(
        (artifactId) =>
          (
            window as unknown as {
              appRouter: {
                navigate: (options: Record<string, unknown>) => Promise<void>;
              };
            }
          ).appRouter.navigate({
            to: "/artifacts/$artifactId",
            params: { artifactId },
            state: { artifactFromConversation: true },
          }),
        PLAN_ID,
      );
      await page.getByRole("button", { name: "Back", exact: true }).waitFor();
      expect(
        await page.getByRole("button", { name: "Back to Artifacts" }).count(),
      ).toBe(0);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.waitForFunction(() => location.pathname === "/artifacts");
      // A link from anywhere else keeps "Back to Artifacts".
      await page.goto(`${ORIGIN}/artifacts/${PLAN_ID}`);
      await page.getByLabel("Back to Artifacts").waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.skipIf(!asked)("the artifacts host", () => {
  test("a public link shows the artifact, labelled as made by a Bot, and nothing else", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      await page.getByText("Made by a Bot").waitFor();
      expect(await page.getByRole("tab").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Share" }).count()).toBe(0);
      expect(
        await page.getByRole("button", { name: "Previous version" }).count(),
      ).toBe(0);
      // Only what the real server answers somebody outside: the record and the current version.
      expect(await unanswered(page)).toEqual([]);
      expect(
        (await asks(page)).map((one) => `${one.method} ${one.path}`),
      ).toEqual(
        expect.arrayContaining([
          `GET /api/v2/organizations/default/artifacts/${SHARED_ID}`,
        ]),
      );
    } finally {
      await page.close();
    }
  }, 60_000);

  test("signed out, the viewer never asks what the real server refuses somebody outside", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      // The fake answers as the real server does: the list, the history, sharing and every write
      // are the sign-in's 401 to somebody outside, whatever the artifact.
      const refused = await page.evaluate(async (id) => {
        // A second version, so the first is one somebody outside can't read.
        const artifact = window.artifactsServer.store.get(id);
        const first = artifact?.versions[0];
        if (artifact && first) artifact.versions.push({ ...first });
        const base = `/api/v2/organizations/default/artifacts/${id}`;
        const status = async (path: string, init?: RequestInit) =>
          (await fetch(path, init)).status;
        const write = {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "k1",
            "if-match": '"1"',
          },
          body: JSON.stringify({ content: { markdown: "x" } }),
        };
        return {
          list: await status("/api/v2/organizations/default/artifacts"),
          versions: await status(`${base}/versions`),
          sharing: await status(`${base}/sharing`),
          save: await status(`${base}/content`, write),
          olderVersion: await status(`${base}/versions/1`),
        };
      }, SHARED_ID);
      expect(refused).toEqual({
        list: 401,
        versions: 401,
        sharing: 401,
        save: 401,
        olderVersion: 404,
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("signed out, an open public artifact closes once it is made private, saying it isn't shared", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      await page.evaluate((id) => {
        const artifact = window.artifactsServer.store.get(id);
        if (artifact) artifact.visibility = "private";
      }, SHARED_ID);
      // The viewer reads the record again on its own; the next read is refused.
      await page
        .getByText(
          "This artifact isn't there, or it hasn't been shared with you. Ask whoever sent you the link to share it.",
        )
        .waitFor({ timeout: 20_000 });
      expect(await page.getByText("Couldn't load").count()).toBe(0);
      expect(
        await page.getByText("Nine renewals are due this quarter.").count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("signed out, an admin switching public links off ends an open public artifact", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${SHARED_ID}?outside=1`,
      host: true,
      theme: "light",
      window: WIDE,
      ready: (one) =>
        one.getByText("Nine renewals are due this quarter.").waitFor(),
    });
    try {
      await page.evaluate(() => {
        window.artifactsServer.policy.publicLinks = "off";
      });
      await page
        .getByText(
          "This artifact isn't there, or it hasn't been shared with you. Ask whoever sent you the link to share it.",
        )
        .waitFor({ timeout: 20_000 });
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * FOUND IN THE END-TO-END RUN. Somebody in the organization who opened a link to an artifact shared
   * with them, on the artifacts host where the app's sign-in never reaches, got "Couldn't load this
   * artifact" and a box for an invitation's code, and no way at all to sign in.
   */
  test("somebody signed out who isn't let in is offered Sign in, which starts the hand-off from the app", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${PLAN_ID}?outside=1`,
      host: true,
      unnamed: true,
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByLabel("Were you sent a code?").waitFor(),
    });
    try {
      // An address the browser follows (Base UI's Button drawn as an <a>), named Sign in.
      const signIn = page.locator("a", { hasText: /^Sign in$/ });
      expect(await signIn.count()).toBeGreaterThan(0);
      const expected = `/api/auth/artifacts-host/start?to=${encodeURIComponent(`/${PLAN_ID}`)}`;
      for (const href of await signIn.evaluateAll((links) =>
        links.map((link) => link.getAttribute("href")),
      ))
        expect(href).toBe(expected);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an invitation's code opens an artifact that isn't public", async () => {
    const { page } = await open({
      entry: "app",
      path: `/${PLAN_ID}?outside=1`,
      host: true,
      // Not open to them yet, so the host names no organization: the code's answer does.
      unnamed: true,
      theme: "light",
      window: WIDE,
      ready: (one) => one.getByLabel("Were you sent a code?").waitFor(),
    });
    try {
      await page.getByLabel("Were you sent a code?").fill("WRONG-CODE");
      await page.getByRole("button", { name: "Open" }).click();
      await page.getByText("didn't work").first().waitFor();
      await page.getByLabel("Were you sent a code?").fill("k7qxm 2rtpb");
      await page.getByRole("button", { name: "Open" }).click();
      // The viewer's own title, above the document's first heading.
      await page
        .getByRole("heading", { name: "Q3 launch plan", level: 1 })
        .first()
        .waitFor();
      await page.getByText("Made by a Bot").waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);
});

/* ----------------------------------------------------------------- Glimpses: every kind, pictured */

/** The card a tool's answer drew for the artifact called `title`. */
const cardOf = (page: Page, title: string) =>
  page.locator("[data-slot=artifact-card]", {
    has: page.getByRole("button", { name: `Open ${title}`, exact: true }),
  });
/** What a glimpse shows once it has read its artifact: a page's picture or frame, a kind's own. */
const DRAWN =
  ":is([data-slot=artifact-page-thumbnail],[data-slot=artifact-page-live],[data-mode=thumbnail])";

/** Whether every one of `inner`'s boxes lies inside `outer`'s. */
async function inside(
  outer: import("playwright-core").Locator,
  inner: import("playwright-core").Locator[],
) {
  const box = await outer.boundingBox();
  if (!box) return false;
  for (const one of inner) {
    const rect = await one.boundingBox();
    if (!rect) return false;
    if (
      rect.x < box.x - 0.5 ||
      rect.y < box.y - 0.5 ||
      rect.x + rect.width > box.x + box.width + 0.5 ||
      rect.y + rect.height > box.y + box.height + 0.5
    )
      return false;
  }
  return true;
}

describe.skipIf(!asked)("glimpses show every kind as itself", () => {
  test("a page's card shows its picture; one still being made runs the page in its sandbox until the picture comes; no card is a placeholder", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "light",
      window: WIDE,
      ready: cardsReady,
    });
    try {
      // Every card, each brought on screen: drawn as its artifact, never a stand-in.
      const titles = [
        "Q3 launch plan",
        "Pipeline dashboard",
        "Pricing calculator",
        "Board update, November",
        "Hiring tracker",
        "Signup flow",
        "Mortgage calculator",
        "Launch countdown",
      ];
      for (const title of titles) {
        const glimpse = cardOf(page, title)
          .first()
          .locator("[data-slot=artifact-glimpse]");
        await glimpse.scrollIntoViewIfNeeded();
        // Drawn by classes the stylesheet was not built for yet: attached first, styled below.
        await glimpse.locator(DRAWN).first().waitFor({ state: "attached" });
      }
      await restyle(page);

      // A page with its picture: the light one, loaded, and the page itself not run.
      const priced = cardOf(page, "Pricing calculator");
      const picture = priced.locator("[data-slot=artifact-page-thumbnail]");
      await picture.waitFor();
      expect(await picture.getAttribute("src")).toContain(
        `/artifacts/${PAGE_ID}/assets/${THUMBNAIL_LIGHT_SHA}`,
      );
      await page.waitForFunction(
        (sha) =>
          [...document.querySelectorAll("img")].some(
            (img) =>
              img.src.includes(sha) &&
              img.complete &&
              img.naturalWidth === 1280,
          ),
        THUMBNAIL_LIGHT_SHA,
      );
      expect(
        await priced.locator("[data-slot=artifact-page-live]").count(),
      ).toBe(0);

      // A page whose picture is still being made: the page itself, sandboxed, out of reach.
      const making = cardOf(page, "Mortgage calculator");
      const frame = making.locator("[data-slot=artifact-page-live]");
      await frame.waitFor();
      expect(await frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(await frame.getAttribute("src")).toStartWith(
        `${ARTIFACTS_HOST}/${PAGE_MAKING_ID}/v/1/content`,
      );
      expect(await frame.getAttribute("tabindex")).toBe("-1");
      expect(
        await frame.evaluate((element) => {
          const box = element.parentElement as HTMLElement;
          return {
            inert: box.inert,
            pointer: getComputedStyle(box).pointerEvents,
          };
        }),
      ).toEqual({ inert: true, pointer: "none" });
      // It runs: the page's own heading drew inside the frame.
      await page
        .frameLocator(
          `[data-slot=artifact-page-live][src*="${PAGE_MAKING_ID}"]`,
        )
        .getByRole("heading", { name: "Pricing" })
        .waitFor();
      expect(
        await making.locator("[data-slot=artifact-page-thumbnail]").count(),
      ).toBe(0);

      // A picture that arrives while the card is on screen takes the frame's place.
      const later = cardOf(page, "Launch countdown");
      await later.scrollIntoViewIfNeeded();
      await later
        .locator("[data-slot=artifact-page-thumbnail]")
        .waitFor({ timeout: 15_000 });
      await later
        .locator("[data-slot=artifact-page-live]")
        .waitFor({ state: "detached", timeout: 15_000 });
      expect(await unanswered(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("in dark, a page's card shows its dark picture", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(),
      theme: "dark",
      window: WIDE,
      ready: cardsReady,
    });
    try {
      const picture = cardOf(page, "Pricing calculator").locator(
        "[data-slot=artifact-page-thumbnail]",
      );
      await picture.waitFor({ state: "attached" });
      await restyle(page);
      await picture.waitFor();
      expect(await picture.getAttribute("src")).toContain(THUMBNAIL_DARK_SHA);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * A page's picture is its 1280 by 720 first screen. The card cut it from the top into a wider,
   * shorter box (`object-cover`), so the card showed mostly empty top and lost the page's lower half.
   * Now it is drawn whole, 16:9, as large as fits inside the card's preview, as a deck's slide is.
   * The page running in its sandbox before its picture comes is fitted the same way.
   */
  for (const theme of THEMES)
    for (const window of [WIDE, PHONE])
      test(`a page's card shows its whole picture, 16:9, inside the preview, ${theme} ${window.width}px`, async () => {
        const { page } = await open({
          entry: "conversation",
          path: conversation(),
          theme,
          window,
          ready: cardsReady,
        });
        try {
          /** The drawn box's shape and whether it fits its card's preview whole, and fills it. */
          const fit = async (title: string, slot: string) => {
            const glimpse = cardOf(page, title)
              .first()
              .locator("[data-slot=artifact-glimpse]");
            await glimpse.scrollIntoViewIfNeeded();
            const drawn = glimpse.locator(`[data-slot=${slot}]`);
            // Drawn by classes the stylesheet was not built for yet: attached first, styled, then seen.
            await drawn.waitFor({ state: "attached" });
            await restyle(page);
            await drawn.waitFor();
            await still(page);
            const outer = await glimpse.boundingBox();
            const inner = await drawn.boundingBox();
            if (!outer || !inner) return null;
            return {
              inside: await inside(glimpse, [drawn]),
              ratio: Math.round((inner.width / inner.height) * 100) / 100,
              // As large as fits: as tall as the preview, or as wide, less the room around it.
              fills:
                Math.abs(inner.height - (outer.height - 24)) <= 1.5 ||
                Math.abs(inner.width - (outer.width - 24)) <= 1.5,
            };
          };
          const whole = { inside: true, ratio: 1.78, fills: true };
          expect(
            await fit("Pricing calculator", "artifact-page-thumbnail"),
          ).toEqual(whole);
          expect(
            await fit("Mortgage calculator", "artifact-page-live"),
          ).toEqual(whole);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await cardOf(page, "Pricing calculator")
              .first()
              .screenshot({
                path: join(
                  shots,
                  `card-page-whole-${theme}-${window.width}.png`,
                ),
              });
            await cardOf(page, "Board update, November")
              .first()
              .screenshot({
                path: join(
                  shots,
                  `card-slides-beside-${theme}-${window.width}.png`,
                ),
              });
          }
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const window of [WIDE, PHONE])
    test(`a deck's card and tile show its whole first slide, and a diagram's card the whole diagram, ${window.width}px`, async () => {
      const { page } = await open({
        entry: "conversation",
        path: conversation(),
        theme: "light",
        window,
        ready: cardsReady,
      });
      try {
        const glimpse = cardOf(page, "Board update, November").locator(
          "[data-slot=artifact-glimpse]",
        );
        await glimpse.scrollIntoViewIfNeeded();
        const title = glimpse.getByText("Board update", { exact: true });
        const subtitle = glimpse.getByText("November 2026", { exact: true });
        await subtitle.waitFor();
        await restyle(page);
        expect(await inside(glimpse, [title, subtitle])).toBe(true);

        // A diagram's card shows the whole diagram too.
        const diagram = cardOf(page, "Signup flow").locator(
          "[data-slot=artifact-glimpse]",
        );
        await diagram.scrollIntoViewIfNeeded();
        const drawing = diagram.locator("svg").first();
        await drawing.waitFor({ state: "attached" });
        await diagram
          .getByText("Invite the team")
          .waitFor({ state: "attached" });
        await restyle(page);
        expect(await inside(diagram, [drawing])).toBe(true);
      } finally {
        await page.close();
      }

      const list = await open({
        entry: "app",
        path: "/artifacts",
        theme: "light",
        window,
        ready: (one) =>
          one.getByRole("button", { name: "Board update, November" }).waitFor(),
      });
      try {
        const tile = list.page.locator("[data-slot=artifact-tile]", {
          has: list.page.getByRole("button", {
            name: "Board update, November",
          }),
        });
        const glimpse = tile.locator("[data-slot=artifact-glimpse]");
        await glimpse.scrollIntoViewIfNeeded();
        const subtitle = glimpse.getByText("November 2026", { exact: true });
        await subtitle.waitFor();
        await restyle(list.page);
        expect(
          await inside(glimpse, [
            glimpse.getByText("Board update", { exact: true }),
            subtitle,
          ]),
        ).toBe(true);
      } finally {
        await list.page.close();
      }
    }, 60_000);
});

/* ----------------------------------------------------------------------- Every screen, looked at */

type Screen = {
  name: string;
  entry: "app" | "conversation";
  path: string;
  host?: boolean;
  ready: (page: Page) => Promise<unknown>;
  /** What the person does next, once the screen is styled. */
  press?: (page: Page) => Promise<unknown>;
  /** Drawn only to be looked at beside the artifact screens, when screenshots are asked for. */
  lookOnly?: boolean;
};

/** The viewer, with the version's content drawn in it (styled after that, not before). */
const panelReady = (page: Page) =>
  inViewer(page)
    .locator(
      ":is([data-slot=artifact-document],[data-slot=artifact-slides],[data-slot=artifact-dashboard],[data-slot=artifact-sheet],[data-slot=artifact-diagram],[data-slot=artifact-page-frame])",
    )
    .first()
    .waitFor();

const SCREENS: Screen[] = [
  {
    name: "conversation-cards",
    entry: "conversation",
    path: conversation(),
    ready: cardsReady,
  },
  {
    name: "panel-older-version",
    entry: "conversation",
    path: conversation(`?artifact=${PLAN_ID}&artifactVersion=2`),
    ready: (page) => page.getByText("You're looking at v2.").waitFor(),
  },
  {
    name: "panel-source",
    entry: "conversation",
    path: conversation(`?artifact=${PLAN_ID}`),
    ready: panelReady,
    press: (page) => page.getByRole("tab", { name: "Source" }).click(),
  },
  {
    name: "panel-versions-menu",
    entry: "conversation",
    path: conversation(`?artifact=${PLAN_ID}`),
    ready: panelReady,
    press: async (page) => {
      await page.getByRole("button", { name: /Choose a version/ }).click();
      await page.getByRole("menuitemradio").first().waitFor();
    },
  },
  {
    name: "panel-dashboard",
    entry: "conversation",
    path: conversation(`?artifact=${DASHBOARD_ID}`),
    ready: (page) =>
      inViewer(page).getByText("Deals by stage").first().waitFor(),
  },
  {
    name: "panel-page",
    entry: "conversation",
    path: conversation(`?artifact=${PAGE_ID}`),
    ready: (page) => page.locator("[data-slot=artifact-page-frame]").waitFor(),
  },
  {
    name: "share-dialog",
    entry: "conversation",
    path: conversation(`?artifact=${PLAN_ID}`),
    ready: panelReady,
    press: async (page) => {
      await page.getByRole("button", { name: "Share" }).click();
      await page.getByRole("dialog").getByText("Asking for access").waitFor();
    },
  },
  {
    name: "share-dialog-link-to-pass-on",
    entry: "conversation",
    path: conversation(`?mail=off&artifact=${PLAN_ID}`),
    ready: panelReady,
    press: async (page) => {
      await page.getByRole("button", { name: "Share" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Asking for access").waitFor();
      // The dialog is drawn with classes of its own, styled before anything in it is pressed.
      await restyle(page);
      await dialog
        .getByRole("textbox", { name: "Email address to invite" })
        .fill("jo@partner.example");
      await dialog.getByRole("button", { name: "Invite", exact: true }).click();
      await dialog.getByText(/Send them this link yourself/).waitFor();
      await dialog
        .getByText(/Send them this link yourself/)
        .scrollIntoViewIfNeeded();
    },
  },
  // Each card's glimpse, on screen: every kind drawn as itself, a page as its picture or itself.
  ...(
    [
      ["card-slides", "Board update, November"],
      ["card-sheet", "Hiring tracker"],
      ["card-diagram", "Signup flow"],
      ["card-page", "Pricing calculator"],
      ["card-page-making", "Mortgage calculator"],
    ] as const
  ).map(
    ([name, title]): Screen => ({
      name,
      entry: "conversation",
      path: conversation(),
      ready: cardsReady,
      press: async (page) => {
        const card = cardOf(page, title);
        await card.scrollIntoViewIfNeeded();
        await card.locator(DRAWN).first().waitFor({ state: "attached" });
        await card.evaluate((element) =>
          element.scrollIntoView({ block: "center" }),
        );
      },
    }),
  ),
  {
    name: "artifacts-grid",
    entry: "app",
    path: "/artifacts",
    ready: (page) =>
      page.getByRole("button", { name: "Pricing calculator" }).waitFor(),
  },
  {
    name: "artifacts-grid-end",
    entry: "app",
    path: "/artifacts",
    ready: (page) =>
      page.getByRole("button", { name: "Pricing calculator" }).waitFor(),
    press: async (page) => {
      const last = page.locator("[data-slot=artifact-tile]").last();
      await last.scrollIntoViewIfNeeded();
      await last.locator(DRAWN).first().waitFor({ state: "attached" });
    },
  },
  {
    name: "artifacts-list",
    entry: "app",
    path: "/artifacts?layout=list",
    ready: (page) =>
      page.getByRole("button", { name: /Pricing calculator/ }).waitFor(),
  },
  {
    name: "artifacts-empty",
    entry: "app",
    path: "/artifacts?empty=1",
    ready: (page) => page.getByText("No artifacts yet").waitFor(),
  },
  {
    name: "artifacts-open",
    entry: "app",
    path: `/artifacts?artifact=${DASHBOARD_ID}`,
    ready: (page) =>
      inViewer(page).getByText("Deals by stage").first().waitFor(),
  },
  {
    name: "full-screen-dashboard",
    entry: "app",
    path: `/artifacts/${DASHBOARD_ID}`,
    ready: (page) =>
      inViewer(page).getByText("Deals by stage").first().waitFor(),
  },
  {
    name: "full-screen-slides",
    entry: "app",
    path: `/artifacts/Zx3Ty8Wq1Pk6Lm2Nb7Vc4D`,
    ready: (page) => inViewer(page).getByText("Highlights").first().waitFor(),
  },
  // A person's cream theme on the deck and the dashboard: the content takes it, the viewer doesn't.
  {
    name: "open-themed-slides",
    entry: "app",
    path: `/artifacts?themed=1&artifact=Zx3Ty8Wq1Pk6Lm2Nb7Vc4D`,
    ready: (page) => inViewer(page).getByText("Board update").first().waitFor(),
  },
  {
    name: "full-screen-themed-slides",
    entry: "app",
    path: `/artifacts/Zx3Ty8Wq1Pk6Lm2Nb7Vc4D?themed=1`,
    ready: (page) => inViewer(page).getByText("Board update").first().waitFor(),
  },
  {
    name: "open-themed-dashboard",
    entry: "app",
    path: `/artifacts?themed=1&artifact=${DASHBOARD_ID}`,
    ready: (page) =>
      inViewer(page).getByText("Deals by stage").first().waitFor(),
  },
  {
    name: "full-screen-themed-dashboard",
    entry: "app",
    path: `/artifacts/${DASHBOARD_ID}?themed=1`,
    ready: (page) =>
      inViewer(page).getByText("Deals by stage").first().waitFor(),
  },
  {
    name: "host-outside-public",
    entry: "app",
    path: `/${SHARED_ID}?outside=1`,
    host: true,
    ready: (page) =>
      page.getByText("Nine renewals are due this quarter.").waitFor(),
  },
  {
    name: "host-outside-code",
    entry: "app",
    path: `/${PLAN_ID}?outside=1`,
    host: true,
    ready: (page) => page.getByLabel("Were you sent a code?").waitFor(),
  },
  {
    name: "host-member",
    entry: "app",
    path: `/${PLAN_ID}`,
    host: true,
    ready: panelReady,
  },
  // One of the app's own pages, to look at beside the new ones.
  {
    name: "teams-page",
    entry: "app",
    path: "/teams",
    lookOnly: true,
    ready: (page) => page.getByText("Finance").first().waitFor(),
  },
];

describe.skipIf(!asked)("the artifact screens hold their layout", () => {
  for (const screen of SCREENS) {
    if (screen.lookOnly && !shots) continue;
    for (const theme of THEMES)
      for (const window of [WIDE, NARROW, PHONE]) {
        test(`${screen.name} in ${theme}, ${window.width}px`, async () => {
          const { page } = await open({
            entry: screen.entry,
            path: screen.path,
            host: screen.host,
            theme,
            window,
            ready: screen.ready,
          });
          try {
            if (screen.press) {
              await screen.press(page);
              await restyle(page);
            }
            await shoot(page, `${screen.name}-${theme}-${window.width}`);
            if (screen.lookOnly) return;
            expect(await measured(page)).toEqual(HOLDS);
            expect(await unanswered(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
  }
});
