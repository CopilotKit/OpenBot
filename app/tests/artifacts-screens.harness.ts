import { afterAll, beforeAll, expect } from "bun:test";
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
  CONTENT_TICKET_MS,
  DASHBOARD_ID,
  PAGE_ID,
  PLAN_ID,
  SHARED_ID,
  THUMBNAIL_DARK_SHA,
  THUMBNAIL_LIGHT_SHA,
  ticketMadeAt,
} from "./artifacts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { browserBuild } from "./browser-bundle";

/**
 * What the artifact screens' browser test files share (artifacts-screens.test.tsx, and the layout
 * cases in artifacts-screens-layout-1.test.tsx and the files numbered after it): the browser and the server's files, a page of the
 * app opened and styled, what a person would see wrong, and the screens whose layout is held.
 *
 * The layout cases are dealt out over several files so the browser jobs run them side by side: in
 * one file they took about nine of its twelve minutes, and the file set the length of a shard.
 * Each file calls `withArtifactsBrowser` for its own browser.
 */
export const shots = process.env.OPENBOT_APP_SHOTS;

export const APP = join(import.meta.dir, "..");
export const ORIGIN = "http://openbot.test";

export const WIDE = { width: 1440, height: 900 };
export const NARROW = { width: 700, height: 900 };
export const PHONE = { width: 390, height: 844 };
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];
export type Window = { width: number; height: number };

export async function bundle(entry: string): Promise<string> {
  const built = await browserBuild({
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
export function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
export function packageStylesheet(id: string): string {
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
export async function stylesheet(classes: string[]): Promise<string> {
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

export let browser: Browser;
export const scripts: Record<string, string> = {};
/** A page version's still pictures, by SHA-256, as the server draws them: real JPEGs of the page. */
export const pictures = new Map<string, Buffer>();

/** An exported file's bytes, as the server streams them. */
export const EXPORTED_PDF = "%PDF-1.7 Q3 launch plan";

/**
 * The server's file downloads, on a real socket. A download leaves the page's own network: the
 * browser fetches it itself, past `page.route`, so a file fulfilled there never arrived (Chromium
 * called the download cancelled, WebKit never started it) while the test still read the name off
 * the link. The browser reaches the app's address through this, as a proxy, and it answers an
 * export's file as `downloadArtifactExport` does.
 */
export let files: ReturnType<typeof Bun.serve> | undefined;

export function withArtifactsBrowser(asked: boolean) {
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
      pictures.set(
        sha,
        await drawing.screenshot({ type: "jpeg", quality: 80 }),
      );
      await drawing.close();
    }
  }, 180_000);

  afterAll(async () => {
    await browser?.close();
    files?.stop(true);
  }, BROWSER_TEARDOWN_MS);
}

/** What a sandboxed page artifact's content looks like when the artifacts host serves it. */
export const PAGE_CONTENT = `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:system-ui;margin:0;padding:24px;background:#fff;color:#111"><h1 style="margin:0 0 8px">Pricing</h1><p>Seats × price, as a page a Bot built.</p></body></html>`;
/** The same page as the bridge draws it when the app is dark: the server's dark picture of it. */
export const PAGE_CONTENT_DARK = PAGE_CONTENT.replace(
  "background:#fff;color:#111",
  "background:#0e131b;color:#f2f4f7",
);

export type Opened = {
  page: Page;
  /** The artifact sockets the page opened, by artifact id. */
  sockets: Map<string, WebSocketRoute>;
};

/**
 * The time on the page's own clock, which a test may have moved on (`page.clock`). A request the
 * page makes while it goes to another address (Back, from full screen) is answered as its old
 * document is torn down, and reading the clock there fails with "Execution context was destroyed":
 * on 11 Dec 2026 that failed "Back says Back and goes back there" twice in one run. The clock the
 * test installed stays with the page across the move, so it is read again from the new document.
 */
async function pageNow(page: Page): Promise<number> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await page.evaluate(() => Date.now());
    } catch (error) {
      const moving = /context was destroyed|navigation/i.test(String(error));
      if (!moving || tries >= 20 || page.isClosed()) throw error;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
    }
  }
}

/**
 * One page of the app: the conversation stand-in or the real app (`entry`), at `path` on the app's
 * address or on the artifacts host (`host`), in a theme and a window, with the server's setup in
 * `query`.
 */
export async function open(options: {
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
  /** A clock the test can move on, for what runs out (a content ticket). */
  clock?: boolean;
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
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  const script = scripts[options.entry] as string;
  const html = (meta: string) =>
    `<!doctype html><html lang="en" class="${options.theme}" style="color-scheme: ${options.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${meta}</head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`;
  const serve =
    (meta: string) => async (route: import("playwright-core").Route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === "/screens.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      /*
       * The host's silent sign-in (`prompt=none`), answered as the real server answers somebody
       * nobody is signed in as in the app: straight back to where they were, by way of
       * `callback?error=login_required` (server: artifacts/sharing/host-sign-in.ts). Its page then
       * offers Sign in. Sent back by the page itself: Playwright doesn't route the request a
       * fulfilled redirect leads to, so a 302 here would land on the network.
       */
      if (
        path === "/api/auth/artifacts-host/start" &&
        url.searchParams.get("prompt") === "none"
      ) {
        const to = url.searchParams.get("to") ?? "/";
        const back = to.startsWith("/") && !to.startsWith("//") ? to : "/";
        return route.fulfill({
          contentType: "text/html",
          headers: { "cache-control": "no-store" },
          body: `<!doctype html><script>location.replace(${JSON.stringify(back)})</script>`,
        });
      }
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
      // A ticket that has run out names nobody, and a page the app framed with one is "Not found",
      // the same answer the real host gives (server artifacts/host/routes.ts `notFound`), by the
      // page's own clock, which a test may move on.
      if (/\/content$/.test(path)) {
        const madeAt = ticketMadeAt(url.searchParams.get("ticket"));
        if (
          madeAt !== null &&
          madeAt + CONTENT_TICKET_MS <=
            (options.clock ? await pageNow(page) : Date.now())
        )
          return route.fulfill({
            status: 404,
            body: "Not found",
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "content-security-policy": "sandbox allow-scripts",
            },
          });
        return route.fulfill({
          status: 200,
          body: PAGE_CONTENT,
          headers: {
            "content-type": "text/html",
            "content-security-policy":
              "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'",
          },
        });
      }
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
  // The page's clock, for a test that moves it on (`page.clock.fastForward`); it runs as usual.
  if (options.clock) await page.clock.install();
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
export function installDesktopWindow() {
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
export function desktopSaid(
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
export function desktopCalls(page: Page, command: string) {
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
export async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

export async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** What a person would see wrong: sideways scroll, a control cut off, a dialog off the screen. */
export async function measured(page: Page) {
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

export const HOLDS = { sideways: false, cut: [], dialogInside: true };

export async function unanswered(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.unanswered.filter(
      (line) => line.startsWith("SPEC") || line.startsWith("REFUSED"),
    ),
  );
}

export async function asks(page: Page) {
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

export const conversation = (query = "") => `/channel/launch${query}`;
/** Inside the open viewer, not a glimpse of the same artifact in a card or a tile. */
export const inViewer = (page: Page) =>
  page.locator("[data-slot=artifact-viewer]");
export const cardsReady = (page: Page) =>
  page.getByRole("button", { name: "Open Pricing calculator" }).waitFor();

/** The card a tool's answer drew for the artifact called `title`. */
export const cardOf = (page: Page, title: string) =>
  page.locator("[data-slot=artifact-card]", {
    has: page.getByRole("button", { name: `Open ${title}`, exact: true }),
  });
/** What a glimpse shows once it has read its artifact: a page's picture or frame, a kind's own. */
export const DRAWN =
  ":is([data-slot=artifact-page-thumbnail],[data-slot=artifact-page-live],[data-mode=thumbnail])";

/** Whether every one of `inner`'s boxes lies inside `outer`'s. */
export async function inside(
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

export type Screen = {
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
export const panelReady = (page: Page) =>
  inViewer(page)
    .locator(
      ":is([data-slot=artifact-document],[data-slot=artifact-slides],[data-slot=artifact-dashboard],[data-slot=artifact-sheet],[data-slot=artifact-diagram],[data-slot=artifact-page-frame])",
    )
    .first()
    .waitFor();

export const SCREENS: Screen[] = [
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

/** One screen's layout case: in a theme, at a width. */
export type LayoutCase = {
  name: string;
  screen: Screen;
  theme: Theme;
  window: Window;
};

/**
 * How many files the layout cases are dealt over: artifacts-screens-layout-1.test.tsx to -4. Each
 * is about two minutes in CI, beside the other files of its shard.
 */
export const LAYOUT_PARTS = 4;

/** Every layout case, in order: each screen in light and dark, wide, narrow and on a phone. */
export function layoutCases(): LayoutCase[] {
  return SCREENS.filter((screen) => !screen.lookOnly || shots).flatMap(
    (screen) =>
      THEMES.flatMap((theme) =>
        [WIDE, NARROW, PHONE].map((window) => ({
          name: `${screen.name} in ${theme}, ${window.width}px`,
          screen,
          theme,
          window,
        })),
      ),
  );
}

/**
 * The cases one file runs: every `LAYOUT_PARTS`th, from its own place on, so each file gets about
 * as many, of every kind of screen, and a screen added to `SCREENS` lands in one of them by itself.
 */
export function layoutPart(part: number): LayoutCase[] {
  return layoutCases().filter((_, index) => index % LAYOUT_PARTS === part - 1);
}

/**
 * A screen holds its layout: nothing scrolls sideways, no control is cut off, a dialog stays on the
 * screen, and the page asked the server nothing it refused.
 */
export async function holdsItsLayout({ screen, theme, window }: LayoutCase) {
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
}
