import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Request } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type {
  Boundaries,
  BoundariesInput,
  BoundaryRule,
  BoundaryTranslation,
} from "@/lib/api/generated/model";
import { personBody } from "./accounts-api";
import {
  CAPABILITIES_PATH,
  deploymentBody,
  NETWORK_POLICIES_PATH,
  SETTINGS_PATH,
  settingsBody,
} from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again, as every WebKit test does (#2907).
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Boundaries after the move to Cedar, in a real browser.
 *
 * An admin reads the list, where every rule is in words and the one OpenBot couldn't move is marked
 * "Rewrite this"; opens it, rewrites it from its English with one press, sees what it would stop,
 * and saves it in Cedar; opens a rule OpenBot moved and reads that it was moved and checked; adds a
 * rule from a sentence, saved in Cedar; and reads Activity, where a move reads in plain words and a
 * refusal names its rule. Every step in light and dark, in a wide window and at a phone's width:
 * the page never scrolls sideways, every control is whole inside the window, and a row's words are
 * never under its actions.
 *
 * The server's answers are served as routes at the API's addresses, from one organization's
 * boundaries as the server keeps them; writes are recorded as they arrived and kept.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/boundaries-screens-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as <step>-<engine>-<theme>-<width>.png.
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
const ORGANIZATION = "/api/v2/organizations/default";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana@northwind.example",
};

const SUBMIT_CEL =
  '(intent == "activate" && contains(element.name, "submit")) || ((tool.name == "computer_key" || tool.name == "computer_type") && intent == "activate")';
const SUBMIT_CEDAR = `forbid (principal, action == OpenBot::Action::"activate", resource)
when {
  context.element.name like "*submit*" ||
  ["computer_key", "computer_type"].contains(context.tool.name)
};`;
const PAYROLL_CEL =
  'intent == "navigate" && matches(page.host, "^pay(roll)?[0-9]+[.]northwind[.]example$")';
const PAYROLL_ENGLISH = "Bots may not open the payroll site";
const PAYROLL_CEDAR = `forbid (principal, action == OpenBot::Action::"navigate", resource)
when {
  context.page.host like "pay*.northwind.example"
};`;
const DELETE_CEDAR = `forbid (principal, action == OpenBot::Action::"run_command", resource)
when { context.command like "*rm *" };`;
const DELETE_ENGLISH = "Bots may not run commands that delete files";
const EVERYTHING_ELSE = "permit (principal, action, resource);";
const GMAIL_ENGLISH = "Bots may not send email from Gmail";
const GMAIL_CEDAR = `forbid (principal, action == OpenBot::Action::"write_tool", resource)
when { context.mcp.server == "gmail" };`;

/** The organization's rules as the server keeps them after the move: one moved, one not, one born in Cedar. */
function startingRules(): BoundaryRule[] {
  return [
    {
      id: "rule_submit",
      effect: "forbid",
      language: "cedar",
      cedar: SUBMIT_CEDAR,
      cel: SUBMIT_CEL,
      name: "Never submit a form",
      description:
        "Stops a Bot pressing a submit button, or Enter while typing.",
      english: "Stops a Bot pressing a submit button, or Enter while typing.",
      englishFrom: "description",
      conversion: {
        tier: "exact",
        status: "converted",
        checked: 1204,
        mismatches: 0,
        at: "2026-12-02T09:00:00.000Z",
      },
    },
    {
      id: "rule_payroll",
      effect: "forbid",
      language: "cel",
      cedar: null,
      cel: PAYROLL_CEL,
      name: "Keep Bots off the payroll site",
      description: "Stops a Bot opening the payroll site.",
      english: PAYROLL_ENGLISH,
      englishFrom: "authoring",
      conversion: {
        tier: "model",
        status: "needs_rewrite",
        checked: 860,
        mismatches: 3,
        at: "2026-12-02T09:00:00.000Z",
      },
    },
    {
      id: "rule_delete",
      effect: "forbid",
      language: "cedar",
      cedar: DELETE_CEDAR,
      cel: null,
      name: null,
      description: null,
      english: DELETE_ENGLISH,
      englishFrom: "authoring",
      conversion: null,
    },
    {
      id: "rule_everything_else",
      effect: "permit",
      language: "cedar",
      cedar: EVERYTHING_ELSE,
      cel: "true",
      name: null,
      description: null,
      english: null,
      englishFrom: null,
      conversion: null,
    },
  ];
}

/** A Bot's action a rule decided, or a rule moved, as the trail records it. */
function auditEvent(
  id: string,
  eventType: string,
  payload: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    actorUserId: null,
    initiatorKind: "deployment",
    initiatorId: null,
    eventType,
    targetType: "computer",
    targetId: null,
    payload,
    createdAt: "2026-12-02T09:00:00.000Z",
    ...extra,
  };
}

const TRAIL = [
  auditEvent(
    "evt_refused",
    "computer.action_refused",
    {
      action: "computer_click",
      element: { role: "button", name: "Submit order" },
      decision: {
        allowed: false,
        mode: "enforce",
        rule: SUBMIT_CEDAR,
        ruleId: "rule_submit",
        ruleName: "Never submit a form",
      },
    },
    {
      actorUserId: DANA.id,
      initiatorKind: "person",
      targetType: "agent",
      targetId: "atlas",
    },
  ),
  auditEvent("evt_moved", "computer.policy_converted", {
    ruleId: "rule_submit",
    name: "Never submit a form",
    cel: SUBMIT_CEL,
    cedar: SUBMIT_CEDAR,
    tier: "exact",
    english: null,
    englishFrom: null,
    checked: 1204,
    mismatches: 0,
    caseOnly: 2,
    examples: [],
    outcome: "converted",
  }),
  auditEvent("evt_kept", "computer.policy_converted", {
    ruleId: "rule_payroll",
    name: "Keep Bots off the payroll site",
    cel: PAYROLL_CEL,
    cedar: `forbid (principal, action == OpenBot::Action::"navigate", resource)
when { context.page.host like "pay*" };`,
    tier: "model",
    english: PAYROLL_ENGLISH,
    englishFrom: "authoring",
    checked: 860,
    mismatches: 3,
    caseOnly: 0,
    examples: [],
    outcome: "needs_rewrite",
  }),
];

/** One organization's boundaries as the server keeps them, for one page. */
class World {
  rules = startingRules();
  mode: Boundaries["mode"] = "enforce";
  /** Every write the page sent: its method, its address under the boundaries, and its body. */
  writes: { method: string; path: string; body: Record<string, unknown> }[] =
    [];
  translated: unknown[] = [];
  replayed: unknown[] = [];

  /** What `getBoundaries` answers: the rules, and the deprecated CEL view beside them. */
  boundaries(): Boundaries {
    const cel = (effect: string) =>
      this.rules
        .filter((rule) => rule.effect === effect && rule.cel)
        .map((rule) => rule.cel as string);
    return {
      mode: this.mode,
      rules: this.rules,
      deny: cel("forbid"),
      allow: cel("permit"),
      labels: Object.fromEntries(
        this.rules
          .filter((rule) => rule.cel && rule.name)
          .map((rule) => [
            rule.cel,
            { name: rule.name, description: rule.description ?? "" },
          ]),
      ),
    };
  }

  /**
   * One rule as the server keeps it after a write that sent `one`: a rule given Cedar is decided in
   * Cedar from then on; a field the write left out keeps what `before` had.
   */
  private kept(
    one: {
      id?: string;
      effect: BoundaryRule["effect"];
      cedar?: string | null;
      cel?: string | null;
      name?: string | null;
      description?: string | null;
      english?: string | null;
    },
    before: BoundaryRule | undefined,
    id: string,
  ): BoundaryRule {
    const cedar = one.cedar ?? null;
    return {
      id,
      effect: one.effect,
      language: cedar ? "cedar" : "cel",
      cedar,
      cel: one.cel ?? (cedar === before?.cedar ? (before?.cel ?? null) : null),
      name: one.name ?? null,
      description: one.description ?? null,
      english: one.english ?? before?.english ?? null,
      englishFrom: one.english ? "authoring" : (before?.englishFrom ?? null),
      conversion: cedar && !before?.cedar ? null : (before?.conversion ?? null),
    };
  }

  /**
   * A write, applied as the server applies it, to the rules as they are when it lands: the whole
   * boundary (PUT), the mode alone (PATCH), or one rule added, changed or removed.
   */
  write(method: string, at: string, body: Record<string, unknown>) {
    this.writes.push({ method, path: at, body });
    if (at === "" && method === "PUT") {
      const input = body as unknown as BoundariesInput;
      this.mode = input.mode;
      if (!input.rules) return;
      this.rules = input.rules.map((one, index) =>
        this.kept(
          one,
          this.rules.find((rule) => rule.id === one.id),
          one.id ?? `rule_new_${index}`,
        ),
      );
      return;
    }
    if (at === "" && method === "PATCH") {
      this.mode = body.mode as Boundaries["mode"];
      return;
    }
    if (at === "/rules" && method === "POST") {
      this.rules = [
        ...this.rules,
        this.kept(
          body as Parameters<World["kept"]>[0],
          undefined,
          `rule_new_${this.rules.length}`,
        ),
      ];
      return;
    }
    const id = at.slice("/rules/".length);
    const before = this.rules.find((rule) => rule.id === id);
    if (!before) return;
    if (method === "DELETE") {
      this.rules = this.rules.filter((rule) => rule !== before);
      return;
    }
    const text = body.cedar !== undefined || body.cel !== undefined;
    const changed = this.kept(
      {
        effect: before.effect,
        cedar: text ? (body.cedar as string | undefined) : before.cedar,
        cel: text ? (body.cel as string | undefined) : before.cel,
        name: body.name === undefined ? before.name : (body.name as string),
        description:
          body.description === undefined
            ? before.description
            : (body.description as string),
        english: body.english as string | undefined,
      },
      before,
      id,
    );
    this.rules = this.rules.map((rule) => (rule === before ? changed : rule));
  }

  answer(request: Request): { status: number; json?: unknown } {
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const base = `${ORGANIZATION}/boundaries`;
    if (
      path === base ||
      path === `${base}/rules` ||
      path.startsWith(`${base}/rules/`)
    ) {
      if (method !== "GET")
        this.write(
          method,
          path.slice(base.length),
          (request.postDataJSON() ?? {}) as Record<string, unknown>,
        );
      return { status: 200, json: this.boundaries() };
    }
    if (path === `${ORGANIZATION}/boundaries/translate`) {
      const body = request.postDataJSON() as { text: string };
      this.translated.push(body);
      const payroll = body.text === PAYROLL_ENGLISH;
      const answer: BoundaryTranslation = {
        language: "cedar",
        rule: payroll ? PAYROLL_CEDAR : GMAIL_CEDAR,
        effect: "deny",
        summary: payroll
          ? "Stops a Bot opening the payroll site."
          : "Stops a Bot sending email from Gmail.",
        explanation: payroll
          ? "Refuses opening any page on a host that starts with pay and ends in northwind.example."
          : "Refuses any action on Gmail that changes something, such as sending an email.",
        compile: { ok: true },
        warning: null,
      };
      return { status: 200, json: answer };
    }
    if (path === `${ORGANIZATION}/boundaries/replay`) {
      this.replayed.push(request.postDataJSON());
      return {
        status: 200,
        json: {
          scanned: 40,
          wouldRefuse: 1,
          wouldAllow: 1,
          unchanged: 38,
          changes: [
            {
              id: "evt_payroll",
              createdAt: "2026-12-01T16:20:00.000Z",
              kind: "computer",
              action: "computer_navigate",
              bot: "atlas",
              page: "https://payroll2.northwind.example/runs",
              element: null,
              command: null,
              file: null,
              initiator: { kind: "person", id: DANA.id },
              was: "allowed",
              would: "refused",
              rule: PAYROLL_CEDAR,
              ruleId: "rule_payroll",
              reason: "Blocked.",
            },
            {
              id: "evt_submit",
              createdAt: "2026-12-01T15:02:00.000Z",
              kind: "computer",
              action: "computer_click",
              bot: "atlas",
              page: "https://shop.northwind.example/checkout",
              element: { role: "button", name: "Submit order" },
              command: null,
              file: null,
              initiator: { kind: "person", id: DANA.id },
              was: "refused",
              would: "allowed",
              rule: null,
              ruleId: null,
              reason: "Allowed.",
            },
          ],
        },
      };
    }
    if (path === `${ORGANIZATION}/deployment`)
      return { status: 200, json: deploymentBody({ edition: "team" }) };
    if (path === `${ORGANIZATION}/people/me`)
      return {
        status: 200,
        json: {
          person: personBody({ ...DANA, role: "admin" }),
          openbotVersion: "v1.3.0",
        },
      };
    if (path === `${ORGANIZATION}/bots`)
      return {
        status: 200,
        json: {
          bots: [
            { ...getGetBotResponseMock().bot, id: "atlas", name: "Atlas" },
          ],
          nextCursor: null,
        },
      };
    if (path === `${ORGANIZATION}/audit-events`) {
      const types = url.searchParams.get("eventType")?.split(",");
      return {
        status: 200,
        json: {
          auditEvents: TRAIL.filter(
            (event) => !types || types.includes(event.eventType),
          ),
          nextCursor: null,
        },
      };
    }
    if (path === SETTINGS_PATH) return { status: 200, json: settingsBody({}) };
    if (path === CAPABILITIES_PATH)
      return { status: 200, json: { capabilities: [], nextCursor: null } };
    if (path === NETWORK_POLICIES_PATH)
      return { status: 200, json: { networkPolicies: [], nextCursor: null } };
    return { status: 404, json: { detail: "Not found." } };
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "boundaries-screens.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** A page at `path`, served by `world`, once `ready` says it is there to look at. */
async function open(
  world: World,
  path: string,
  engine: string,
  theme: Theme,
  window: Window,
  ready: (page: Page) => Promise<unknown>,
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
  await page.route(`${ORIGIN}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, pathname.split("/").pop() ?? "");
    if (pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (pathname.startsWith("/api/")) {
      const { status, json } = world.answer(route.request());
      return json === undefined
        ? route.fulfill({ status })
        : route.fulfill({ status, json });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await ready(page);
  await restyle(page);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Styles what the page draws now: a click drew something the last stylesheet was not built for. */
async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

/** What a person would see wrong: sideways scroll, a control cut off, words under a button. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(element).visibility !== "hidden" &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [
      ...document.body.querySelectorAll(
        "button, a, input, textarea, [role=checkbox], [role=switch]",
      ),
    ]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      // Not a control inside a strip that scrolls sideways on purpose (Activity's views, its table).
      .filter((control) => {
        for (
          let box = control.parentElement;
          box && box !== document.body;
          box = box.parentElement
        ) {
          const overflow = getComputedStyle(box).overflowX;
          if (
            (overflow === "auto" || overflow === "scroll") &&
            box.scrollWidth > box.clientWidth
          )
            return false;
        }
        return true;
      })
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    const overlapping: string[] = [];
    for (const row of document.body.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    /*
     * Words that run out of the box they are set in, past a card's edge: a long Cedar name or an
     * unbroken `OpenBot::Action::"activate"` in a narrow column. The page doesn't scroll sideways
     * for it, since the panel clips it, so it is measured on the words themselves. Not inside a box
     * that clips or scrolls on purpose (a truncated name, Activity's table).
     */
    const spilled: string[] = [];
    const inset = document.querySelector("[data-slot=sidebar-inset]");
    const walker = document.createTreeWalker(
      inset ?? document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      let box = node.parentElement;
      while (box && getComputedStyle(box).display.startsWith("inline"))
        box = box.parentElement;
      if (!box || !shown(box)) continue;
      // Clipped by its own box on purpose (truncate, line-clamp), or in Activity's table, which
      // scrolls sideways on purpose.
      if (getComputedStyle(box).overflowX !== "visible") continue;
      if (box.closest("[data-slot=table-container]")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const words = range.getBoundingClientRect();
      // The nearest box that draws an edge around it: a card, a field, the panel.
      let edge: Element | null = box;
      while (edge && getComputedStyle(edge).borderRightWidth === "0px")
        edge = edge.parentElement;
      const edgeRight = edge
        ? edge.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(edge).borderRightWidth)
        : innerWidth;
      if (
        words.right > box.getBoundingClientRect().right + 1 ||
        words.right > edgeRight + 0.5 ||
        words.right > innerWidth + 0.5
      )
        spilled.push(node.textContent.trim().slice(0, 40));
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      spilled,
    };
  });
}

const FINE = { sideways: false, cut: [], overlapping: [], spilled: [] };

/** Looks at what the page shows now: saved when screenshots are asked for, and held to FINE. */
async function look(page: Page, name: string) {
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
  }
  expect(await measured(page)).toEqual(FINE);
}

/** The visible text of the page's main panel, for what it must and must never say. */
const panelText = (page: Page) =>
  page.locator("[data-slot=sidebar-inset]").innerText();

const row = (page: Page, title: string) =>
  page.locator("[data-slot=item]").filter({ hasText: title });

describe.skipIf(!asked)("Boundaries on Cedar", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE]) {
        const tag = `${engine}-${theme}-${window.width}`;

        test(`the list reads every rule in words and marks the one to rewrite, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/boundaries",
            engine,
            theme,
            window,
            (one) => one.getByText("Bots may never").waitFor(),
          );
          try {
            await look(page, `boundaries-list-${tag}`);
            // The one rule still in the old language is marked on its row, and only that one.
            await expectSettled(() =>
              row(page, "Keep Bots off the payroll site")
                .getByText("Rewrite this")
                .isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              page.getByText("Rewrite this").count(),
            ).toBe(1);
            await page
              .getByText(
                "1 rule uses the old rule language. Open it to rewrite it.",
              )
              .waitFor();
            // A rule nobody named reads as its English, never as its Cedar.
            await row(page, DELETE_ENGLISH).waitFor();
            const text = await panelText(page);
            expect(text).not.toContain("forbid");
            expect(text).not.toContain("context.");
            expect(text).toContain(
              "Allowed. A Bot can do anything no rule above stops, within its own permissions.",
            );
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a rule to rewrite is rewritten from its English, replayed, and saved in Cedar, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/boundaries",
            engine,
            theme,
            window,
            (one) => one.getByText("Keep Bots off the payroll site").waitFor(),
          );
          try {
            await row(page, "Keep Bots off the payroll site").click();
            await page
              .getByRole("heading", { name: "Keep Bots off the payroll site" })
              .waitFor();
            await restyle(page);
            await look(page, `boundaries-rewrite-${tag}`);

            await page
              .getByRole("heading", { name: "Rewrite this rule" })
              .waitFor();
            // Its English first, then the rule as it is written now.
            const order = await page.evaluate(
              ([english, rule]) => {
                const words = [...document.querySelectorAll("p")].find(
                  (node) => node.textContent === english,
                );
                const field = document.querySelector<HTMLTextAreaElement>(
                  "textarea#rule-expression",
                );
                return {
                  words: Boolean(words),
                  rule: field?.value === rule,
                  first: Boolean(
                    words &&
                      field &&
                      words.compareDocumentPosition(field) &
                        Node.DOCUMENT_POSITION_FOLLOWING,
                  ),
                };
              },
              [PAYROLL_ENGLISH, PAYROLL_CEL],
            );
            expect(order).toEqual({ words: true, rule: true, first: true });

            // One press writes it again from those words, in Cedar.
            await page.getByRole("button", { name: "Rewrite it" }).click();
            await page
              .getByText(
                "Of the last 40 recorded actions, this rule would have stopped 1.",
              )
              .waitFor();
            expect(world.translated).toEqual([
              { text: PAYROLL_ENGLISH, language: "cedar" },
            ]);
            await expectSettled(() =>
              page.locator("textarea#rule-expression").inputValue(),
            ).toBe(PAYROLL_CEDAR);
            // Replayed on its own, in Cedar, with everything else allowed.
            expect(world.replayed.at(-1)).toEqual({
              boundaries: {
                mode: "enforce",
                rules: [
                  { effect: "forbid", cedar: PAYROLL_CEDAR },
                  { effect: "permit", cedar: EVERYTHING_ELSE },
                ],
              },
            });
            await restyle(page);
            await page
              .locator("textarea#rule-expression")
              .scrollIntoViewIfNeeded();
            await still(page);
            await look(page, `boundaries-rewrite-written-${tag}`);

            await page.getByRole("button", { name: "Save rule" }).click();
            await page
              .getByRole("heading", { name: "Rewrite this rule" })
              .waitFor({ state: "detached" });
            // That rule's new text alone, with the sentence it was written from.
            expect(world.writes.at(-1)).toEqual({
              method: "PATCH",
              path: "/rules/rule_payroll",
              body: {
                cedar: PAYROLL_CEDAR,
                english: PAYROLL_ENGLISH,
                authoring: { source: "english", text: PAYROLL_ENGLISH },
              },
            });
            // In its place, under its id and name; the other rules as they were.
            expect(world.rules.map((rule) => rule.id)).toEqual([
              "rule_submit",
              "rule_payroll",
              "rule_delete",
              "rule_everything_else",
            ]);
            expect(world.rules[1]).toMatchObject({
              cedar: PAYROLL_CEDAR,
              name: "Keep Bots off the payroll site",
              description: "Stops a Bot opening the payroll site.",
              english: PAYROLL_ENGLISH,
            });
            expect(world.rules[0]).toMatchObject({
              cedar: SUBMIT_CEDAR,
              name: "Never submit a form",
            });
            await restyle(page);
            await look(page, `boundaries-rewritten-${tag}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a rule OpenBot moved says it was moved and checked, its English before its Cedar, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/boundaries",
            engine,
            theme,
            window,
            (one) => one.getByText("Never submit a form").waitFor(),
          );
          try {
            await row(page, "Never submit a form").click();
            await page
              .getByRole("heading", { name: "Never submit a form" })
              .waitFor();
            await page.getByText("Recently stopped").waitFor();
            await restyle(page);
            await look(page, `boundaries-converted-${tag}`);
            await page
              .getByText(
                "Moved from the old rule language and checked. It decided all 1,204 test actions as before.",
              )
              .waitFor();
            await expectSettled(() =>
              page.locator("textarea#rule-expression").inputValue(),
            ).toBe(SUBMIT_CEDAR);
            await expectSettled(() =>
              page.getByText("Rewrite this").count(),
            ).toBe(0);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a rule written in English is added in Cedar, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/boundaries",
            engine,
            theme,
            window,
            (one) => one.getByText("Bots may never").waitFor(),
          );
          try {
            await page.locator("a", { hasText: "Add rule" }).first().click();
            // Written by hand: the field says the language, and what a rule can check opens under it.
            await page.getByText("Write your own").click();
            await page.getByText("What a rule can check").click();
            await page
              .getByText("context.mcp.server, .tool, .effect")
              .waitFor();
            await restyle(page);
            await page
              .getByText("What a rule can check")
              .scrollIntoViewIfNeeded();
            await still(page);
            await look(page, `boundaries-new-own-${tag}`);
            // A template already in place, kept in either language, is not offered twice: its
            // choice under Start from can't be pressed, and it is the only one.
            const startFrom = page.locator("section", {
              has: page.getByRole("heading", { name: "Start from" }),
            });
            await expectSettled(() =>
              startFrom.getByRole("button", { disabled: true }).count(),
            ).toBe(1);

            await page.getByText("Describe it in words").click();
            await page.getByLabel("Describe the rule").fill(GMAIL_ENGLISH);
            await page.getByRole("button", { name: "Write rule" }).click();
            const replayed = page.getByText(
              "Of the last 40 recorded actions, this rule would have stopped 1.",
            );
            await replayed.waitFor();
            expect(world.translated).toEqual([
              { text: GMAIL_ENGLISH, language: "cedar" },
            ]);
            await expectSettled(() =>
              page.locator("textarea#rule-expression").inputValue(),
            ).toBe(GMAIL_CEDAR);
            await restyle(page);
            await page
              .locator("textarea#rule-expression")
              .scrollIntoViewIfNeeded();
            await still(page);
            await look(page, `boundaries-new-${tag}`);

            await page.getByRole("button", { name: "Add rule" }).click();
            await page.getByText("Bots may never").waitFor();
            // The one rule, added after the rules in force.
            expect(world.writes.at(-1)).toEqual({
              method: "POST",
              path: "/rules",
              body: {
                effect: "forbid",
                cedar: GMAIL_CEDAR,
                name: GMAIL_ENGLISH,
                description: "Stops a Bot sending email from Gmail.",
                english: GMAIL_ENGLISH,
                authoring: { source: "english", text: GMAIL_ENGLISH },
              },
            });
            expect(world.rules).toHaveLength(5);
            await row(page, GMAIL_ENGLISH).waitFor();
            await restyle(page);
            await look(page, `boundaries-list-added-${tag}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Activity says a move in plain words, and a refusal by its rule's name, in ${tag}`, async () => {
          const world = new World();
          const page = await open(
            world,
            "/admin/audit",
            engine,
            theme,
            window,
            (one) => one.getByText("Stopped by: Never submit a form").waitFor(),
          );
          try {
            await look(page, `activity-${tag}`);
            const moved = page
              .getByRole("row")
              .filter({ hasText: "Moved, and checked" });
            const movedText = await moved.innerText();
            expect(movedText).toContain(
              "Move a boundary to the new rule language",
            );
            expect(movedText).toContain("Rule: Never submit a form");
            expect(movedText).toContain(
              "It decided all 1,204 test actions as before.",
            );
            const kept = page
              .getByRole("row")
              .filter({ hasText: "Still in the old rule language" });
            const keptText = await kept.innerText();
            expect(keptText).toContain("Rule: Keep Bots off the payroll site");
            expect(keptText).toContain(
              "The new version decided 3 of 860 test actions differently, so the old rule still applies.",
            );
            expect(keptText).toContain(`Written from: “${PAYROLL_ENGLISH}”`);
            // The old text over the new, stacked, never side by side.
            const before = await kept.getByText("Before", { exact: true });
            const after = await kept.getByText("Tried", { exact: true });
            const [a, b] = await Promise.all([
              before.boundingBox(),
              after.boundingBox(),
            ]);
            expect(a && b ? b.y > a.y : false).toBe(true);
            expect(a && b ? Math.abs(b.x - a.x) < 1 : false).toBe(true);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
