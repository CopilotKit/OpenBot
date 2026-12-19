import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * An approval card says what the action does and where it goes, and only a click or a key picks an
 * answer: in a real browser, in the app's stylesheet, light and dark, at a laptop's width and a
 * phone's.
 *
 * Found in the parity runs on staging (2026-12-04):
 *  - PX-44, PX-33: a "Send message on Slack" card showed no channel and no text.
 *  - PX-36: a Slack message update read "Share private information with other people" over raw JSON.
 *  - PX-40, PX-45: moving the pointer across a card made "Allow for this conversation" look picked,
 *    and the runner re-picked Allow once twice before sending.
 *
 * Any app's action, read from the names of its arguments; these three are the shapes the runs saw.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-card-says-what-and-where.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. OPENBOT_APP_SHOTS=<dir> saves each state.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    // The transcript the app draws, from the conversation the test serves.
    entrypoints: [
      join(import.meta.dir, "approval-answered-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const call = (id: string, name: string, args: object) => ({
  id: `a-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});

const POST = {
  channel: "C0CPQKJ2HTN",
  markdown_text:
    "S44: Episode 31 recap is up.\n\n> Getting a draft is easy now. The last ten percent is where the work lives.",
};
const EMAIL = {
  recipient_email: "david@copilotkit.ai",
  subject: "Lakeshore recap S45",
  body: "<p>Hi David,</p><p>Proposal at <b>$186K</b>, BAA template by Thursday.</p>",
};
const UPDATE_PREVIEW =
  "Pipeline update – week 49 (C)\n75 open deals at Stage 1 or later · $4,895,132";
/*
 * A command on the Bot's own computer, as OpenBot Cloud asked one (dogfooding, 8 Dec 2026). The card
 * read "Run a command on workspace" over a reason about the home folder, and the person took it for
 * a folder on their own computer, which no Bot there can reach.
 */
const COMMAND = "cd ~/ccswitch && git worktree list; ls ~ /tmp; ls ~/.ssh";
// Auto-review's reason as the server words it for the card; its own reasoning stays on the trail.
const COMMAND_REASON =
  "OpenBot checked this against your request and your rules, and wants you to confirm it first.";

const MESSAGES = [
  {
    id: "u1",
    role: "user",
    content:
      "Recap the call, email it to me and post it to #bot-parity-testing.",
  },
  call("post-1", "mcp__composio-slack__SLACK_SEND_MESSAGE", POST),
  call("email-1", "mcp__composio-gmail__GMAIL_SEND_EMAIL", EMAIL),
  call("update-1", "mcp__composio-slack__SLACK_UPDATES_A_MESSAGE", {
    channel: "C0CPQKJ2HTN",
    ts: "1796406644.485489",
  }),
  call("command-1", "computer_run_command", { command: COMMAND }),
];

const pending = (
  id: string,
  toolCallId: string,
  toolRef: string,
  args: object,
  reason: string,
  // A computer's command is asked about on its `workspace` (`approvalScopeOf` on the server).
  scope = toolRef.split("/")[0],
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-04T16:31:00.000Z",
  action: {
    botId: "parity-test",
    toolRef,
    effect: toolRef.startsWith("openbot/") ? "share_private" : "write",
    scope,
    threadId: "thread-1",
    toolCallId,
    args,
    target: {},
    policy: { behaviour: "ask", source: "safety", reason, kind: "sending" },
  },
});

const REQUESTS = [
  pending(
    "approval-post",
    "post-1",
    "composio-slack/SLACK_SEND_MESSAGE",
    POST,
    "Sending something to other people asks you first.",
  ),
  pending(
    "approval-email",
    "email-1",
    "composio-gmail/GMAIL_SEND_EMAIL",
    EMAIL,
    "Sending something to other people asks you first.",
  ),
  pending(
    "approval-update",
    "update-1",
    "openbot/share_private_information",
    {
      audience: "composio-slack: C0CPQKJ2HTN",
      recipients: 0,
      contentDigest: "digest",
      preview: UPDATE_PREVIEW,
    },
    "",
  ),
  pending(
    "approval-command",
    "command-1",
    "computer_run_command",
    { command: COMMAND },
    COMMAND_REASON,
    "workspace",
  ),
];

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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/answered.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/conversation.json")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(MESSAGES),
      });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const read = approvalInboxResponse(path, {
        enabled: true,
        requests: REQUESTS,
      });
      if (read)
        return route.fulfill({
          status: read.status,
          contentType: "application/json",
          body: await read.text(),
        });
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/answered.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  return page;
}

async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (
        animation.effect?.getComputedTiming().iterations !==
        Number.POSITIVE_INFINITY
      )
        animation.finish();
  });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

const cards = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

/** A row's painted background, as the person sees it. */
const background = (page: Page, card: number, answer: string) =>
  cards(page)
    .nth(card)
    .locator("label", { hasText: answer })
    .evaluate((row) => getComputedStyle(row).backgroundColor);

const WINDOWS = [
  { width: 1440, height: 1400 },
  { width: 390, height: 2200 },
];

describe.skipIf(!asked)("an approval card", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS) {
        const name = `${engine}-${theme}-${window.width}`;

        test(`says what and where, and holds its answer under the pointer, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            await cards(page).nth(3).waitFor({ timeout: 15_000 });
            await styled(page);
            await shoot(page, `card-what-where-${name}`);

            const post = (await cards(page).nth(0).textContent()) ?? "";
            const email = (await cards(page).nth(1).textContent()) ?? "";
            const update = (await cards(page).nth(2).textContent()) ?? "";
            const command = (await cards(page).nth(3).textContent()) ?? "";

            // The pointer passes over every answer of the first card, and rests on the second.
            const first = cards(page).nth(0);
            for (const answer of [
              "Deny",
              APPROVAL_CHOICES.allow_always.label,
              "Allow for this conversation",
            ])
              await first.locator("label", { hasText: answer }).hover();
            await styled(page);
            await shoot(page, `card-hover-${name}`);

            // Where each goes, and the words it sends, never JSON.
            expect(post).toContain("C0CPQKJ2HTN");
            expect(post).toContain("Episode 31 recap is up");
            expect(email).toContain("david@copilotkit.ai");
            expect(email).toContain("Lakeshore recap S45");
            expect(email).toContain("BAA template by Thursday");
            expect(email).not.toContain("<p>");
            expect(update).toContain("C0CPQKJ2HTN");
            expect(update).toContain("on Slack");
            expect(update).not.toContain("other people");
            // A command on the Bot's own computer says whose, never "on workspace" and never a bare
            // "its", which the heading has no subject for (dogfooding, 16 Dec 2026).
            expect(command).toContain("Run a command on the Bot's computer");
            expect(command).not.toContain("on workspace");
            expect(command).not.toContain("its computer");
            // And what will happen: the command itself, whole, on the card that asks about it.
            await expectSettled(() =>
              cards(page)
                .nth(3)
                .getByLabel("Command", { exact: true })
                .textContent(),
            ).toBe(COMMAND);
            for (const text of [post, email, update]) {
              expect(text).not.toContain('{"');
              expect(text).not.toContain('":');
            }

            // Nothing was picked by it: the first answer is still the one, and the button says so.
            await expectSettled(() =>
              first.getByRole("radio", { name: "Allow once" }).isChecked(),
            ).toBe(true);
            await expectSettled(() =>
              first
                .getByRole("radio", { name: "Allow for this conversation" })
                .isChecked(),
            ).toBe(false);
            await expectSettled(() =>
              first.getByRole("button", { name: "Allow once" }).count(),
            ).toBe(1);
            // And nothing looks picked by it: the row under the pointer is painted as the rows
            // nobody has picked, and only the picked row stands out.
            const hovered = await background(
              page,
              0,
              "Allow for this conversation",
            );
            const unpicked = await background(
              page,
              0,
              APPROVAL_CHOICES.allow_always.label,
            );
            const picked = await background(page, 0, "Allow once");
            expect(hovered).toBe(unpicked);
            expect(picked).not.toBe(unpicked);

            // A click picks, and a key picks.
            await first
              .locator("label", { hasText: "Allow for this conversation" })
              .click();
            await expectSettled(() =>
              first
                .getByRole("button", { name: "Allow for this conversation" })
                .count(),
            ).toBe(1);
            await first
              .getByRole("radio", { name: "Allow for this conversation" })
              .focus();
            await page.keyboard.press("ArrowDown");
            await expectSettled(() =>
              first
                .getByRole("radio", {
                  name: APPROVAL_CHOICES.allow_always.label,
                })
                .isChecked(),
            ).toBe(true);

            // Nothing scrolls sideways.
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});
