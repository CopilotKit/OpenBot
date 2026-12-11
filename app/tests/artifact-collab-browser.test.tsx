import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContext,
  Page,
  WebSocketRoute,
} from "playwright-core";
import { compile } from "tailwindcss";
import {
  type FakeArtifactServer,
  fakeArtifactServer,
  type Person,
} from "./artifact-pages-api";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Comments, presence and a page artifact's capabilities, in a real browser, with two people.
 *
 * Each person opens the slice's viewer screens (artifact-collab-browser.fixture.tsx) in a browser of
 * their own, against one stand-in server shared by both (artifact-pages-api.ts), which the test
 * answers every request from and whose conversation events socket it speaks for. The page artifact is
 * a real `<iframe sandbox="allow-scripts">` running the real page runtime (window.openbot), talking
 * to the real capability host through a MessageChannel: consent asked in the viewer, a no kept, the
 * model streamed, apps through the Bot picked, and a shared vote one person casts reaching the other
 * person's page live. Presence is the app's own hook: one person sees the other arrive.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-collab-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved in light and dark, at 400 and 1280 wide.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ANA: Person = { id: "user_ana", name: "Ana Ruiz", image: null };
const BEN: Person = { id: "user_ben", name: "Ben Okafor", image: null };

async function bundle(
  entry: string,
  format: "esm" | "iife" = "esm",
): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    target: "browser",
    format,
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

/** Style the page for every class it has drawn so far, dialogs and menus included. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

let app: string;
let pageScript: string;
let runtime: string;
let browser: Browser;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  if (!asked) return;
  app = await bundle("artifact-collab-browser.fixture.tsx");
  // Both are classic scripts in the page, as the kit's runtime.js is.
  pageScript = await bundle("artifact-collab-page.fixture.ts", "iife");
  runtime = await bundle("../src/lib/artifacts/bridge/page-runtime.ts", "iife");
  const playwright = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  for (const context of contexts) await context.close();
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** A browser of one person's own, on the shared server, with the socket the test speaks for. */
async function personBrowser(
  server: FakeArtifactServer,
  who: Person,
  sockets: { who: Person; ws: WebSocketRoute }[],
  options: { width: number; theme: "light" | "dark" } = {
    width: 1280,
    theme: "light",
  },
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: 900 },
    colorScheme: options.theme,
    reducedMotion: "reduce",
  });
  contexts.push(context);
  const face = join(packageDir("@fontsource-variable/figtree"), "files");
  await context.routeWebSocket(/conversation-events/, (ws) => {
    sockets.push({ who, ws });
  });
  // The artifact's own socket (who may see it changed): open, and quiet.
  await context.routeWebSocket(/\/artifacts\/[^/]+\/events/, () => {});
  await context.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${options.theme}" style="color-scheme: ${options.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
      });
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: app });
    // The page artifact at its address, as the artifacts host serves it: sandboxed, no network of
    // its own, the kit's runtime first and then the page's own script.
    if (url.pathname === "/content/page_1")
      return route.fulfill({
        contentType: "text/html",
        headers: {
          "content-security-policy":
            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'",
        },
        body: `<!doctype html><html><head><meta charset="utf-8"><script>${runtime.replaceAll("</script", "<\\/script")}</script><style>body{font-family:system-ui,sans-serif;margin:24px;color:var(--foreground,#0f172a);background:var(--background,#fff)}h1{font-size:20px;margin:0 0 8px}.row{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}button{font:inherit;color:inherit;padding:6px 12px;border:1px solid var(--border,#cbd5e1);border-radius:6px;background:transparent}ul{padding-left:20px}</style></head><body><script>${pageScript.replaceAll("</script", "<\\/script")}</script></body></html>`,
      });
    const font = join(face, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The file a Bot sent, drawn beside the comment cards for comparison.
    if (url.pathname.includes("/attachments/"))
      return route.fulfill({ contentType: "text/csv", body: "day,votes\n" });
    if (url.pathname.startsWith("/api/")) {
      const answer = await server.fetch(
        url.toString(),
        {
          method: request.method(),
          body: request.postData() ?? undefined,
        },
        who,
      );
      return route.fulfill({
        status: answer.status,
        headers: Object.fromEntries(answer.headers.entries()),
        body: Buffer.from(await answer.arrayBuffer()),
      });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  return context;
}

async function open(context: BrowserContext, query = ""): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  await page.goto(`${ORIGIN}/${query}`);
  return page;
}

/** The consent dialog, once it asks this question; answered with the button named. */
async function answer(
  page: Page,
  question: string,
  button: "Allow" | "Don't allow",
) {
  const dialog = page.getByRole("dialog", { name: question });
  await dialog.waitFor();
  // Styled, the dialog sits over its backdrop; unstyled, the backdrop would take the press.
  await style(page);
  await dialog.getByRole("button", { name: button, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
}

/** Until the shared server says something happened, for at most ten seconds. */
async function until(happened: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!happened()) {
    if (Date.now() > deadline) throw new Error("It never happened.");
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/** The two artifacts the viewer opens: a page (a lunch poll) and a document. */
function withArtifacts(server: FakeArtifactServer) {
  server.artifacts.page_1 = {
    title: "Team lunch",
    kind: "page",
    content: { files: { "index.html": "<!-- poll -->" }, entry: "index.html" },
    contentUrl: `${ORIGIN}/content/page_1`,
  };
  server.artifacts.doc_1 = {
    title: "Q3 revenue review",
    kind: "document",
    content: {
      markdown:
        "# Q3 revenue review\n\nIn the third quarter, revenue grew in every region except the north, where two large renewals moved into October.\n\n## What changed\n\nThe new pricing page lifted trial sign-ups by a fifth.",
    },
  };
  return server;
}

function seeded(server: FakeArtifactServer, artifactId: string) {
  const ana = {
    kind: "person",
    personId: ANA.id,
    name: ANA.name,
    image: null,
    botId: null,
    botName: null,
  };
  const at = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  server.threads = [
    {
      id: "thread_1",
      artifactId,
      version: 1,
      anchor:
        artifactId === "doc_1"
          ? {
              kind: "text",
              exact: "revenue grew in every region except the north",
              prefix: "In the third quarter, ",
            }
          : null,
      status: "open",
      createdBy: ana,
      createdAt: at(40),
      updatedAt: at(5),
      resolvedAt: null,
      resolvedBy: null,
      botRequest: {
        botId: "atlas",
        botName: "Atlas",
        sentBy: ANA.id,
        sentByName: ANA.name,
        sentAt: at(6),
        state: "answered",
        conversationId: "conv_1",
      },
      comments: [
        {
          id: "c1",
          threadId: "thread_1",
          body:
            artifactId === "doc_1"
              ? "Can we say why the north fell short?"
              : "Can we add Wednesday as a choice?",
          author: ana,
          createdAt: at(40),
          canDelete: true,
        },
        {
          id: "c2",
          threadId: "thread_1",
          body:
            artifactId === "doc_1"
              ? "Added that two large renewals moved into October."
              : "Added Wednesday as a third choice and kept the two votes already in.",
          author: { ...ana, kind: "bot", botId: "atlas", botName: "Atlas" },
          createdAt: at(5),
          canDelete: true,
        },
      ],
      canResolve: true,
    },
    {
      id: "thread_2",
      artifactId,
      version: 1,
      anchor: null,
      status: "open",
      createdBy: { ...ana, personId: BEN.id, name: BEN.name },
      createdAt: at(3),
      updatedAt: at(3),
      resolvedAt: null,
      resolvedBy: null,
      botRequest: null,
      comments: [
        {
          id: "c3",
          threadId: "thread_2",
          body: "Could this show who voted, not just the counts?",
          author: { ...ana, personId: BEN.id, name: BEN.name },
          createdAt: at(3),
          canDelete: false,
        },
      ],
      canResolve: false,
    },
  ];
  server.viewers = [
    {
      personId: BEN.id,
      name: BEN.name,
      image: null,
      since: new Date().toISOString(),
    },
    {
      personId: "user_cy",
      name: "Cy Li",
      image: null,
      since: new Date().toISOString(),
    },
  ];
  return server;
}

describe.skipIf(!asked)(
  "comments, presence and page capabilities in the viewer",
  () => {
    test("two people see each other, a page asks before it uses anything, and a shared vote reaches the other page", async () => {
      const server = withArtifacts(fakeArtifactServer("page_1", ANA));
      const sockets: { who: Person; ws: WebSocketRoute }[] = [];
      server.onActivity = (frame, to) => {
        for (const socket of sockets)
          if (to.includes(socket.who.id)) socket.ws.send(JSON.stringify(frame));
      };

      const ana = await open(await personBrowser(server, ANA, sockets));
      const anaFrame = ana.frameLocator('iframe[title="Team lunch"]');
      // The poll reads its votes as it loads, so it asks for storage at once.
      await answer(ana, "Let this page save data?", "Allow");
      expect(server.decisions.storage).toBe("allow");
      // Alone, nobody else's face is drawn.
      expect(
        await ana
          .getByRole("list", { name: /has this open|have this open/ })
          .count(),
      ).toBe(0);

      const ben = await open(await personBrowser(server, BEN, sockets));
      const benFrame = ben.frameLocator('iframe[title="Team lunch"]');
      await answer(ben, "Let this page save data?", "Allow");

      // Each sees the other arrive, in the viewer's own header.
      await ana
        .getByRole("list", { name: "Ben Okafor has this open" })
        .waitFor();
      await ben.getByRole("list", { name: "Ana Ruiz has this open" }).waitFor();

      // Ana votes; Ben's page shows it without anybody reloading.
      await anaFrame.getByRole("button", { name: "Thursday" }).click();
      await anaFrame.getByText("You voted Thursday.").waitFor();
      await benFrame.getByText("Thursday: 1").waitFor();
      await benFrame.getByRole("button", { name: "Friday" }).click();
      await anaFrame.getByText("Friday: 1").waitFor();
      expect(
        [...server.documents.values()]
          .filter((doc) => doc.scope === "shared")
          .map((doc) => (doc.value as { choice: string }).choice)
          .sort(),
      ).toEqual(["Friday", "Thursday"]);

      // A no is kept: the page gets nothing, and says so.
      await anaFrame.getByRole("button", { name: "Summarise" }).click();
      await answer(ana, "Let this page ask the model?", "Don't allow");
      await anaFrame
        .getByText("The model isn't available to this page.")
        .waitFor();
      expect(server.decisions.model).toBe("deny");
      // Asked again by the page, the person isn't asked again.
      const reads = () =>
        server.requests.filter((one) => one.endsWith("/page/permissions"))
          .length;
      const before = reads();
      await anaFrame.getByRole("button", { name: "Summarise" }).click();
      // The viewer reads the kept answer again, finds the no, and asks nobody.
      await until(() => reads() > before);
      await anaFrame
        .getByText("The model isn't available to this page.")
        .waitFor();
      expect(await ana.getByRole("dialog").count()).toBe(0);

      // Ben lets the model answer, and it streams into his page.
      await benFrame.getByRole("button", { name: "Summarise" }).click();
      await answer(ben, "Let this page ask the model?", "Allow");
      await benFrame.getByText("Thursday won, 6 votes to 4.").waitFor();

      // Who is viewing, and an app action through the Bot picked.
      await anaFrame.getByRole("button", { name: "Say hello" }).click();
      await answer(ana, "Let this page know who you are?", "Allow");
      await anaFrame.getByText("Hello, Ana Ruiz.").waitFor();
      await anaFrame.getByRole("button", { name: "Find the plan" }).click();
      await ana
        .getByRole("dialog", { name: "Let this page use your apps?" })
        .waitFor();
      await shoot(ana, "viewer-consent-apps-light-1280");
      await answer(ana, "Let this page use your apps?", "Allow");
      await anaFrame
        .getByText('Google Drive: [{"name":"Roadmap (roadmap)"}]')
        .waitFor();
      expect(server.botIds.apps).toBe("atlas");

      // Page permissions, from the viewer's menu, says what was answered.
      await ana.getByRole("button", { name: "More actions" }).click();
      await style(ana);
      await ana.getByRole("menuitem", { name: "Page permissions" }).click();
      const permissions = ana.getByRole("dialog", { name: "Page permissions" });
      await permissions.getByText("Allowed, with Atlas's apps.").waitFor();
      await permissions.getByText("Not allowed.").waitFor();
      await shoot(ana, "viewer-permissions-light-1280");
      await ana.keyboard.press("Escape");

      // Ben closes it: Ana stops seeing him at once, not after the server's 60 seconds. (Leaving as
      // the page itself goes away, on pagehide, is a request this browser's routing can't see.)
      await ben.getByRole("button", { name: "Close", exact: true }).click();
      await ana
        .getByRole("list", { name: "Ben Okafor has this open" })
        .waitFor({ state: "detached" });
    }, 120_000);

    test("on a public link or an outside invitation: no comments, no presence, and a page gets no capability", async () => {
      const server = withArtifacts(
        seeded(fakeArtifactServer("page_1", ANA), "page_1"),
      );
      const page = await open(
        await personBrowser(server, ANA, []),
        "?artifact=page_1&outside",
      );
      const frame = page.frameLocator('iframe[title="Team lunch"]');
      await frame.getByRole("heading", { name: "Team lunch" }).waitFor();
      await frame.getByRole("button", { name: "Say hello" }).click();
      await frame.getByText("Hello, whoever you are.").waitFor();
      expect(await page.getByRole("dialog").count()).toBe(0);
      expect(await page.getByRole("tab", { name: "Comments" }).count()).toBe(0);
      expect(
        await page
          .getByRole("list", { name: /have this open|has this open/ })
          .count(),
      ).toBe(0);
      expect(
        server.requests.filter(
          (request) =>
            request.includes("/page/") ||
            request.includes("/comment-threads") ||
            request.includes("/presence"),
        ),
      ).toEqual([]);
    }, 120_000);

    test("words picked in a document become the next comment's quote, and a thread's quote takes the person back to them", async () => {
      const server = withArtifacts(
        seeded(fakeArtifactServer("doc_1", ANA), "doc_1"),
      );
      const page = await open(
        await personBrowser(server, ANA, []),
        "?artifact=doc_1&place=panel",
      );
      await page.getByText("The new pricing page lifted").waitFor();
      await page.evaluate(() => {
        const paragraph = [...document.querySelectorAll("p")].find((one) =>
          one.textContent?.includes("two large renewals"),
        );
        const text = paragraph?.firstChild as Text;
        const start = text.data.indexOf("two large renewals");
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + "two large renewals".length);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
      });
      await page.getByRole("button", { name: "Comment on this" }).click();
      const comments = page.getByRole("tabpanel");
      await comments.getByText("two large renewals", { exact: true }).waitFor();
      await page.getByLabel("New comment").fill("Which two?");
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await until(() =>
        server.requests.some((request) =>
          request.startsWith(
            "POST /api/v2/organizations/default/artifacts/doc_1/comment-threads",
          ),
        ),
      );
      // A thread's quote opens the words it was left on.
      await page
        .getByRole("button", {
          name: /revenue grew in every region except the north/,
        })
        .click();
      await page
        .getByRole("tab", { name: "Preview", selected: true })
        .waitFor();
      // The words are picked once the preview is drawn again.
      await page.waitForFunction(
        () =>
          getSelection()?.toString() ===
          "revenue grew in every region except the north",
      );
    }, 120_000);

    /*
     * A resolved thread says who resolved it at the end of its actions. Where that can't sit beside
     * Reply and Reopen, on a phone, it starts on the thread's left under them, as the design draws
     * it there, rather than being pushed to the right edge of a line of its own.
     */
    test("on a phone a resolved thread's status starts on the left, under Reply and Reopen", async () => {
      const server = withArtifacts(
        seeded(fakeArtifactServer("page_1", ANA), "page_1"),
      );
      const [first, ...rest] = server.threads as Record<string, unknown>[];
      if (!first) throw new Error("no thread");
      server.threads = [
        {
          ...first,
          status: "resolved",
          resolvedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
          resolvedBy: first.createdBy,
        },
        ...rest,
      ];
      const viewer = await open(
        await personBrowser(server, ANA, [], { width: 400, theme: "light" }),
      );
      await viewer.getByRole("tab", { name: "Comments" }).click();
      await viewer.getByRole("tab", { name: "Resolved" }).click();
      const thread = viewer.getByRole("article").first();
      await thread.getByRole("button", { name: "Reopen" }).waitFor();
      await style(viewer);
      const place = await thread.evaluate((article) => {
        const reply = [...article.querySelectorAll("button")]
          .find((button) => button.textContent?.trim() === "Reply")
          ?.getBoundingClientRect();
        const status = [...article.querySelectorAll("[data-slot=badge]")]
          .find((badge) => badge.textContent?.startsWith("Resolved by"))
          ?.getBoundingClientRect();
        if (!reply || !status) return null;
        return {
          ownLine: status.top >= reply.bottom,
          fromReply: Math.round(status.left - reply.left),
        };
      });
      expect(place).toEqual({ ownLine: true, fromReply: 0 });
    }, 120_000);

    for (const theme of ["light", "dark"] as const)
      for (const width of [400, 1280]) {
        test(`the screens, in ${theme} at ${width}`, async () => {
          const pageServer = withArtifacts(
            seeded(fakeArtifactServer("page_1", ANA), "page_1"),
          );
          pageServer.decisions.storage = "allow";
          pageServer.decisions.apps = "allow";
          pageServer.botIds.apps = "atlas";
          pageServer.decisions.model = "deny";
          const context = await personBrowser(pageServer, ANA, [], {
            width,
            theme,
          });
          // Full screen: the comments beside the page when wide, behind a tab when narrow.
          const viewer = await open(context);
          await viewer
            .getByRole("list", { name: "2 others have this open" })
            .waitFor();
          if (width < 1024)
            await viewer.getByRole("tab", { name: "Comments" }).click();
          await viewer.getByRole("article").first().waitFor();
          await shoot(viewer, `viewer-page-${theme}-${width}`);
          const overflow = await viewer.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(overflow).toBeLessThanOrEqual(0);

          // Page permissions, from the viewer's menu.
          await viewer.getByRole("button", { name: "More actions" }).click();
          await style(viewer);
          await viewer
            .getByRole("menuitem", { name: "Page permissions" })
            .click();
          await viewer
            .getByRole("dialog", { name: "Page permissions" })
            .getByText("Allowed, with Atlas's apps.")
            .waitFor();
          await shoot(viewer, `viewer-permissions-${theme}-${width}`);

          // The panel beside a conversation, on a document: the Comments tab with a quote picked.
          const docServer = withArtifacts(
            seeded(fakeArtifactServer("doc_1", ANA), "doc_1"),
          );
          const docContext = await personBrowser(docServer, ANA, [], {
            width,
            theme,
          });
          const panel = await open(docContext, "?artifact=doc_1&place=panel");
          await panel.getByRole("tab", { name: "Comments" }).click();
          await panel.getByRole("article").first().waitFor();
          await shoot(panel, `viewer-panel-comments-${theme}-${width}`);

          const consent = await open(context, "?view=consent");
          await consent
            .getByRole("dialog", { name: "Let this page use your apps?" })
            .waitFor();
          await shoot(consent, `consent-${theme}-${width}`);

          const cards = await open(context, "?view=cards");
          await cards
            .getByRole("figure", { name: "Replied to a comment" })
            .waitFor();
          await shoot(cards, `cards-${theme}-${width}`);

          const admin = await open(context, "?view=admin");
          const presence = admin.getByRole("switch", {
            name: "Show who has an artifact open",
          });
          // Unstyled, a switch has no size, so it is found by being there, then styled.
          await presence.waitFor({ state: "attached" });
          await style(admin);
          await shoot(admin, `admin-${theme}-${width}`);
          await presence.click();
          await admin
            .getByText("Off. Nobody sees who else has an artifact open.")
            .waitFor();
          expect(pageServer.collaboration.presence).toBe(false);
        }, 180_000);
      }
  },
);
