import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { personBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * THE APP TELLS THE SERVER WHICH CONVERSATION IS ON SCREEN, AND WHETHER THE PERSON CAN SEE IT, in a
 * real browser. FOUND ON STAGING (2026-12-12, held-out task HX-06): a walk-away task paused on
 * "Waiting on you" at its cost limit, because the tester had OpenBot open in other tabs and the
 * server counted that as watching every run. Now the app says on its conversation events socket
 * which conversations it shows and whether the page is visible (`conversationView`,
 * api/asyncapi.yaml), and the server counts a run as watched only in its own conversation, seen.
 *
 * In Chromium and WebKit, through the app's own gate and frame (the sidebar holds the socket) and a
 * conversation page that says it is on screen as every one does (`useMarkOpenChannelRead`), over
 * real HTTP and a real WebSocket to a server on this machine, which records what the page sends.
 * Hiding is told to the page as the Page Visibility API tells it (`visibility`, below).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/conversation-view-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/org_acme";
const ME = `${ORGANIZATION}/people/me`;
const EVENTS = `${ORGANIZATION}/conversation-events`;

type View = { type: string; conversationIds: string[]; visible: boolean };

/** One OpenBot on 127.0.0.1, signed in, that keeps every message its conversation events socket hears. */
class FakeOpenBot {
  private server: ReturnType<typeof Bun.serve<undefined>> | undefined;
  origin = "";
  /** What the page sent on the socket, in order. */
  readonly heard: View[] = [];

  constructor(private readonly script: string) {}

  start() {
    this.server = Bun.serve<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) => {
        const path = new URL(request.url).pathname;
        if (
          path === EVENTS &&
          request.headers.get("upgrade")?.toLowerCase() === "websocket" &&
          server.upgrade(request)
        )
          return undefined;
        return this.answer(path);
      },
      websocket: {
        message: (_socket, message) => {
          this.heard.push(JSON.parse(String(message)) as View);
        },
      },
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
    return this;
  }

  stop() {
    this.server?.stop(true);
  }

  private answer(path: string): Response {
    if (path === "/screens.js")
      return new Response(this.script, {
        headers: { "content-type": "text/javascript" },
      });
    if (!path.startsWith("/api/"))
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    if (
      path === "/api/v2/organizations/default/deployment" ||
      path === `${ORGANIZATION}/deployment`
    )
      return Response.json(
        GetDeploymentResponse.parse({
          ...getGetDeploymentResponseMock(),
          edition: "team",
          authProviders: ["google"],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
          dataChanged: [],
        }),
      );
    if (path === "/api/v2/people/me/organizations")
      return Response.json(
        ListOrganizationsResponse.parse({
          organizations: [
            {
              id: "org_acme",
              slug: "acme",
              name: "Acme",
              role: "member",
              active: true,
              personal: false,
            },
          ],
          canCreate: false,
          nextCursor: null,
        }),
      );
    if (path === ME)
      return Response.json({
        person: personBody({
          id: "bea",
          name: "Bea Lund",
          email: "bea@example.com",
          role: "member",
          onboarding: null,
        }),
        openbotVersion: "v1.2.19",
      });
    if (path === `${ME}/terms`)
      return Response.json({
        current: null,
        accepted: null,
        acceptanceNeeded: false,
      });
    if (path === `${ME}/ai-connection`)
      return Response.json({
        connection: null,
        organization: { ready: false, provider: null },
        uses: "personal",
        required: true,
        available: true,
        signIns: [],
      });
    if (path === `${ORGANIZATION}/shortened-tool-names`)
      return Response.json({ names: {} });
    return Response.json(
      { status: 404, code: "NOT_FOUND", detail: "Not found." },
      {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      },
    );
  }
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
    entrypoints: [
      join(import.meta.dir, "conversation-view-browser.fixture.tsx"),
    ],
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
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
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
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/**
 * The page told it is hidden, or shown again, as the browser tells it when its tab goes behind
 * another or its window is minimized: `visibilityState` and a `visibilitychange`. Headless Chromium
 * and WebKit keep a tab behind another visible, so the change is made the way rejoin-fresh-token-
 * browser.test.tsx makes it.
 */
async function visibility(page: Page, state: "hidden" | "visible") {
  await page.evaluate((to) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => to,
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => to === "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

/** Until the server has heard this view last, as the page sent it. */
async function heardLast(openbot: FakeOpenBot, view: Omit<View, "type">) {
  const expected = { type: "conversationView", ...view };
  for (let tries = 0; tries < 200; tries += 1) {
    if (Bun.deepEquals(openbot.heard.at(-1), expected)) return;
    await Bun.sleep(25);
  }
  expect(openbot.heard.at(-1)).toEqual(expected);
}

describe.skipIf(!asked)(
  "The app tells the server which conversation is on screen",
  () => {
    for (const engine of engines) {
      test(`switching conversation, going Home and hiding the tab each send the update, in ${engine}`, async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const openbot = new FakeOpenBot(script).start();
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
        });
        await context.addInitScript(() => {
          localStorage.setItem("openbot-was-signed-in", "1");
        });
        const page: Page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        try {
          await page.goto(`${openbot.origin}/channel/conv-x`);
          await page
            .getByRole("heading", { level: 1, name: "Conversation conv-x" })
            .waitFor();
          await heardLast(openbot, {
            conversationIds: ["conv-x"],
            visible: true,
          });

          // Another conversation.
          await page.getByRole("link", { name: "Walk-away task" }).click();
          await heardLast(openbot, {
            conversationIds: ["conv-y"],
            visible: true,
          });

          // Home shows no conversation.
          await page.getByRole("link", { name: "Home" }).click();
          await heardLast(openbot, { conversationIds: [], visible: true });

          // Back in the conversation, then the tab hidden: still on screen, nobody can see it.
          await page.getByRole("link", { name: "Walk-away task" }).click();
          await heardLast(openbot, {
            conversationIds: ["conv-y"],
            visible: true,
          });
          await visibility(page, "hidden");
          await heardLast(openbot, {
            conversationIds: ["conv-y"],
            visible: false,
          });

          // And shown again.
          await visibility(page, "visible");
          await heardLast(openbot, {
            conversationIds: ["conv-y"],
            visible: true,
          });

          // Nothing sent twice in a row: each message is a change.
          for (let index = 1; index < openbot.heard.length; index += 1)
            expect(openbot.heard[index]).not.toEqual(openbot.heard[index - 1]);
        } finally {
          await context.close();
          openbot.stop();
        }
      }, 60_000);
    }
  },
);
