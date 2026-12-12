import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { bundle } from "./artifacts-screens.harness";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  alerts,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  shows,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * Pressed 2, 3 or 50 times, a write is made once. The import's drop, Add to memory, a project's
 * paste, Enterprise history's Connect, Sync now and hourly switch, and Continue with, each pressed
 * again and again in the same moment (before the screen has redrawn, as a double click or an
 * impatient person does), and the same file dropped in a second tab.
 *
 * FOUND LIVE: eight quick clicks on Add to memory sent eight imports, and the page showed the last
 * answer ("already known") rather than what the first one added; the project paste sent one per
 * click too. `isPending` disables a button only on the next render, so every press until then went.
 *
 * Each press here is held to one request, and a press of the same thing again (the same paste, the
 * same file in another tab) carries the first press's Idempotency-Key, so the server, which makes a
 * keyed write once and answers again with the first answer (Stripe's and the IETF
 * Idempotency-Key draft's rule, as OpenBot's API does), gives the one result, and the page shows it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/import-repeat-presses-browser.test.tsx
 *
 * Chromium by default, as CI has it; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** How many times each control is pressed in the one moment. */
const PRESSES = 8;
const EXPORT = {
  name: "chatgpt-export.zip",
  bytes: 4_096,
  lastModified: Date.UTC(2026, 11, 8, 9),
};
const ANSWER =
  "```\n## Instructions\n- Answer in British English.\n\n## Memories\n- I have a dog called Biscuit.\n- I'm learning Portuguese.\n```";
const PROJECT_ANSWER =
  "```\nName: Garden\n\n## Instructions\nPlan the vegetable beds for the season.\n```";
const CLAUDE_KEY = "sk-ant-api01-compliance-not-a-real-key-RxIA";
const SEVERAL_PEOPLE =
  "This export holds your whole organization's chats. To bring each member's chats to their own account, an admin connects Claude Enterprise under Admin, Enterprise history.";

const json = (status: number, body: unknown, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type":
        status >= 400 ? "application/problem+json" : "application/json",
      ...headers,
    },
  });

const problem = (status: number, code: string, detail: string, headers = {}) =>
  json(
    status,
    {
      type: `https://open.bot/errors/${code.toLowerCase()}`,
      title: detail,
      status,
      detail,
      code,
      category: "conflict",
      retryable: status === 409,
      requestId: "req_test",
      traceId: "trace_test",
    },
    headers,
  );

type Import = {
  id: string;
  status: string;
  source: string;
  sourceName: string;
  fileName: string;
  sizeBytes: number;
  partBytes: number;
  partCount: number;
  maxFileBytes: number;
  receivedParts: number[];
  createdAt: string;
  summary?: unknown;
};

/**
 * The server as these screens reach it. A write with an Idempotency-Key is made once: the same key
 * again while the first is still going is refused as in progress (409, Retry-After), and once it has
 * answered, answered again with that answer, marked `Idempotent-Replayed`, as OpenBot's API does
 * (the server).
 */
class Server extends HeldServer {
  /** Each write's Idempotency-Key, as `METHOD path key`. */
  keyed: string[] = [];
  /** The writes actually made, the keyed ones once each. */
  made: string[] = [];
  private answered = new Map<
    string,
    { status: number; body: string; type: string } | "going"
  >();
  imports = new Map<string, Import>();
  memoryImports = 0;
  sync: Record<string, unknown> | null = null;
  bot = "general";
  /** The refusal every start answers with, as the server refuses a file at start. */
  refuseStart: Response | null = null;

  async answer(
    method: string,
    url: URL,
    body: string | null,
    headers: Record<string, string> = {},
    bytes: Buffer | null = null,
  ): Promise<Response | undefined> {
    const key = headers["idempotency-key"];
    // A part of an upload is bytes, not JSON.
    const text = /\/parts\/\d+$/.test(url.pathname) ? null : body;
    if (method === "GET" || !key)
      return super.answer(method, url, text, headers, bytes);
    const id = `${method} ${url.pathname} ${key}`;
    this.keyed.push(id);
    const kept = this.answered.get(id);
    if (kept === "going") {
      this.written.push(`${method} ${url.pathname}`);
      return problem(
        409,
        "IDEMPOTENCY_IN_PROGRESS",
        "This request is still being handled.",
        { "retry-after": "1" },
      );
    }
    if (kept) {
      this.written.push(`${method} ${url.pathname}`);
      return new Response(kept.body, {
        status: kept.status,
        headers: { "content-type": kept.type, "idempotent-replayed": "true" },
      });
    }
    this.answered.set(id, "going");
    const response = await super.answer(method, url, text, headers, bytes);
    if (!response || response.status >= 500) {
      this.answered.delete(id);
      return response;
    }
    this.made.push(`${method} ${url.pathname}`);
    const saved = {
      status: response.status,
      body: response.status === 204 ? "" : await response.text(),
      type: response.headers.get("content-type") ?? "application/json",
    };
    this.answered.set(id, saved);
    return new Response(saved.status === 204 ? null : saved.body, {
      status: saved.status,
      headers: { "content-type": saved.type },
    });
  }

  write(method: string, url: URL, body: unknown) {
    const path = url.pathname;
    const imports = `${ORGANIZATION}/assistant-imports`;
    if (path === imports && method === "POST") {
      const { sizeBytes, fileName, source } = body as {
        sizeBytes: number;
        fileName: string;
        source: string;
      };
      const made: Import = {
        id: `aim_${this.imports.size + 1}`,
        status: "waiting-for-file",
        source,
        sourceName: "ChatGPT",
        fileName,
        sizeBytes,
        partBytes: 32 * 1024 * 1024,
        partCount: 1,
        maxFileBytes: 4 * 1024 ** 3,
        receivedParts: [],
        createdAt: new Date().toISOString(),
      };
      this.imports.set(made.id, made);
      return json(201, made);
    }
    const part = path.match(/\/assistant-imports\/([^/]+)\/parts\/(\d+)$/);
    if (part) {
      const one = this.imports.get(part[1] ?? "");
      if (!one) return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Gone.");
      if (!one.receivedParts.includes(Number(part[2])))
        one.receivedParts.push(Number(part[2]));
      one.status = "ready";
      return json(200, one);
    }
    const start = path.match(/\/assistant-imports\/([^/]+)\/start$/);
    if (start) {
      const one = this.imports.get(start[1] ?? "");
      if (!one) return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Gone.");
      // Refused before anything changes: the import waits, ready, as it was.
      if (this.refuseStart) return this.refuseStart.clone();
      if (one.status !== "ready")
        return problem(
          409,
          "ASSISTANT_IMPORT_STARTED",
          "This import has started already.",
        );
      one.status = "importing";
      return json(202, one);
    }
    const project = path.match(
      /\/assistant-imports\/([^/]+)\/projects\/([^/]+)\/instructions$/,
    );
    if (project) {
      const one = this.imports.get(project[1] ?? "");
      if (!one) return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Gone.");
      one.summary = gardenSummary("added");
      return json(200, one);
    }
    if (path === `${ORGANIZATION}/people/me/memory-imports`) {
      this.memoryImports += 1;
      const first = this.memoryImports === 1;
      return json(200, {
        keptIn: "memory",
        memories: [],
        added: first ? 2 : 0,
        unchanged: first ? 0 : 2,
        skipped: 0,
        instructions: first ? "added" : "unchanged",
        notes: [],
      });
    }
    const sync = `${ORGANIZATION}/import-syncs/claude-enterprise`;
    if (path === sync && method === "PUT") {
      this.sync = connectedSync();
      return json(200, this.sync);
    }
    if (path === sync && method === "DELETE") {
      this.sync = null;
      return new Response(null, { status: 204 });
    }
    if (path === `${sync}/runs` && this.sync) {
      this.sync = { ...this.sync, running: true };
      return json(202, this.sync);
    }
    if (path === `${sync}/pause` && this.sync) {
      this.sync = { ...this.sync, state: "paused", nextSyncAt: null };
      return json(200, this.sync);
    }
    if (path === `${sync}/resume` && this.sync) {
      this.sync = { ...this.sync, state: "active" };
      return json(200, this.sync);
    }
    if (path === `${ORGANIZATION}/conversations/conversation-lisbon`) {
      const { botId } = body as { botId: string };
      if (botId === this.bot)
        return problem(
          409,
          "CONVERSATION_BOT_UNCHANGED",
          "This conversation is with that Bot already.",
        );
      this.bot = botId;
      return json(200, {
        id: "conversation-lisbon",
        botIds: [botId],
        name: BOTS.find((one) => one.id === botId)?.name ?? botId,
        threadId: `thread-${botId}`,
      });
    }
    return undefined;
  }

  read(url: URL, body?: unknown) {
    const path = url.pathname;
    if (path === `${ORGANIZATION}/assistant-imports`)
      return json(200, { items: [...this.imports.values()], nextCursor: null });
    const one = path.match(/\/assistant-imports\/([^/]+)$/);
    if (one) {
      const found = this.imports.get(one[1] ?? "");
      return found
        ? json(200, found)
        : problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Gone.");
    }
    if (path === `${ORGANIZATION}/import-syncs/claude-enterprise`)
      return this.sync
        ? json(200, this.sync)
        : problem(404, "IMPORT_SYNC_NOT_FOUND", "This sync isn't connected.");
    if (path === `${ORGANIZATION}/conversations/conversation-lisbon`)
      return json(200, {
        id: "conversation-lisbon",
        agentIds: [this.bot],
        threadId: `thread-${this.bot}`,
        active: true,
      });
    if (path === `${ORGANIZATION}/bots/read`)
      return answerBotsList(
        url.href,
        { method: "POST", body: JSON.stringify(body ?? {}) },
        { visible: BOTS, hidden: [] },
      );
    if (path === `${ORGANIZATION}/bots`)
      return answerBotsList(
        url.href,
        { method: "GET" },
        { visible: BOTS, hidden: [] },
      );
    return undefined;
  }
}

const BOTS = [
  {
    id: "general",
    name: "General Assistant",
    title: "Helps with anything",
    avatarSeed: "general",
    systemOwned: true,
  },
  {
    id: "stock-agent",
    name: "Trip Planner",
    title: "Plans trips",
    avatarSeed: "stock-agent",
    mine: true,
  },
];

function gardenSummary(instructions: "missing" | "added") {
  return {
    conversations: { added: 3, updated: 0, unchanged: 0, skipped: 0 },
    instructions: "none",
    projects: [{ botId: "bot-garden", name: "Garden", instructions }],
  };
}

function connectedSync() {
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  return {
    source: "claude-enterprise",
    state: "active",
    running: false,
    keyHint: "…RxIA",
    workspaceId: null,
    connectedAt: ago(1),
    nextSyncAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    lastSucceededAt: null,
    lastSync: null,
  };
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("import-repeat-presses.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

const browserOf = (engine: string) => {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
};

/**
 * Presses the control `times` times in the one moment: each click lands before the page has
 * redrawn, as a double click or a held key does.
 */
function pressAtOnce(
  page: Page,
  find:
    | { button: string }
    | { dialogButton: string }
    | { option: string }
    | { switchOf: string },
  times = PRESSES,
) {
  return page.evaluate(
    ({ find, times }) => {
      const target =
        "button" in find
          ? [...document.querySelectorAll("button")].find(
              (button) => button.textContent?.trim() === find.button,
            )
          : "dialogButton" in find
            ? [...document.querySelectorAll("[role=dialog] button")].find(
                (button) => button.textContent?.trim() === find.dialogButton,
              )
            : "option" in find
              ? [...document.querySelectorAll("[role=option]")].find((option) =>
                  option.textContent?.includes(find.option),
                )
              : document.querySelector(
                  `[role=switch][aria-label="${find.switchOf}"]`,
                );
      if (!(target instanceof HTMLElement))
        throw new Error(`nothing to press: ${JSON.stringify(find)}`);
      for (let press = 0; press < times; press += 1) target.click();
    },
    { find, times },
  );
}

/** Drops the export on the drop box `times` times in the one moment, as one file each time. */
function dropAtOnce(page: Page, times = PRESSES) {
  return page.evaluate(
    ({ file, times }) => {
      const box = document.querySelector("[data-slot=export-drop]");
      if (!box) throw new Error("no drop box");
      for (let drop = 0; drop < times; drop += 1) {
        const data = new DataTransfer();
        data.items.add(
          new File([new Uint8Array(file.bytes)], file.name, {
            type: "application/zip",
            lastModified: file.lastModified,
          }),
        );
        box.dispatchEvent(
          new DragEvent("drop", {
            dataTransfer: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    },
    { file: EXPORT, times },
  );
}

const landed = (page: Page) =>
  page.evaluate(
    () => document.querySelector("[data-landed]")?.textContent?.trim() ?? "",
  );

/** Until the page has landed on `what`. */
async function landedOn(page: Page, what: string) {
  let last = "";
  await waitUntil(
    async () => {
      last = await landed(page);
      return last === what;
    },
    () => `the page to land on ${what} (it is on ${JSON.stringify(last)})`,
    { every: 25 },
  );
}

/** The writes a path got, keyed or not, every one the page sent. */
const sentTo = (server: Server, method: string, path: string) =>
  server.written.filter((one) => one === `${method} ${ORGANIZATION}${path}`);

/** The keys the page sent a path, in order. */
const keysTo = (server: Server, method: string, path: string) =>
  server.keyed
    .filter((one) => one.startsWith(`${method} ${ORGANIZATION}${path} `))
    .map((one) => one.split(" ").at(-1));

describe.skipIf(!asked)("a write pressed again and again is made once", () => {
  for (const engine of engines) {
    const open = async (server: Server, path: string, ready: string) => {
      const page = await openScreen({
        browser: browserOf(engine),
        script,
        server,
        path,
        ready,
      });
      // Let go and closed when the test ends, however it ends: a wait that never ends never
      // reaches its `finally`.
      atTestEnd(async () => {
        server.releaseAll();
        await page.close();
      });
      return page;
    };

    test(`an export dropped again and again is one import, and the same file in another tab is the same import, in ${engine}`, async () => {
      const server = new Server();
      const first = await open(
        server,
        "/settings/imports/new",
        "Drop your zip file here",
      );
      let second: Page | null = null;
      try {
        await dropAtOnce(first);
        await landedOn(first, "Import aim_1");
        expect(sentTo(server, "POST", "/assistant-imports")).toHaveLength(1);
        expect(server.imports.size).toBe(1);
        expect(server.imports.get("aim_1")?.status).toBe("importing");

        // The same file, in another tab: the same key, the same import, nothing sent twice.
        second = await open(
          server,
          "/settings/imports/new",
          "Drop your zip file here",
        );
        await dropAtOnce(second, 3);
        await landedOn(second, "Import aim_1");
        const keys = keysTo(server, "POST", "/assistant-imports");
        expect(keys).toHaveLength(2);
        expect(new Set(keys).size).toBe(1);
        expect(server.imports.size).toBe(1);
        expect(
          server.made.filter((one) => one.endsWith("/start")),
        ).toHaveLength(1);
        expect(await alerts(second)).toEqual([]);
      } finally {
        server.releaseAll();
        await first.close();
        await second?.close();
      }
    }, 45_000);

    test(`the same export dropped in two tabs at the same moment is one import, in ${engine}`, async () => {
      const server = new Server();
      const first = await open(
        server,
        "/settings/imports/new",
        "Drop your zip file here",
      );
      const second = await open(
        server,
        "/settings/imports/new",
        "Drop your zip file here",
      );
      try {
        // The first tab's import is still being made when the second tab's arrives.
        server.writes = deferred();
        await dropAtOnce(first, 2);
        await dropAtOnce(second, 2);
        await waitUntil(
          () => sentTo(server, "POST", "/assistant-imports").length >= 2,
          "the second tab to send its import",
          { every: 25 },
        );
        server.writes.release();
        server.writes = null;
        await landedOn(first, "Import aim_1");
        await landedOn(second, "Import aim_1");
        expect(server.imports.size).toBe(1);
        expect(new Set(keysTo(server, "POST", "/assistant-imports")).size).toBe(
          1,
        );
        expect(
          server.made.filter((one) => one.endsWith("/start")),
        ).toHaveLength(1);
        expect(await alerts(first)).toEqual([]);
        expect(await alerts(second)).toEqual([]);
      } finally {
        server.releaseAll();
        await first.close();
        await second.close();
      }
    }, 45_000);

    test(`a whole organization's export is refused with where its chats go instead, and no Try again, in ${engine}`, async () => {
      const server = new Server();
      // As the server refuses it (the server, imports/importers/claude.ts).
      server.refuseStart = json(422, {
        type: "https://open.bot/errors/assistant-import-several-people",
        title: "This export holds more than one person's chats.",
        status: 422,
        detail: SEVERAL_PEOPLE,
        code: "ASSISTANT_IMPORT_SEVERAL_PEOPLE",
        category: "validation",
        retryable: false,
        requestId: "req_test",
        traceId: "trace_test",
      });
      const page = await open(
        server,
        "/settings/imports/new",
        "Drop your zip file here",
      );
      try {
        await dropAtOnce(page, 1);
        expect(await shows(page, { text: SEVERAL_PEOPLE, present: true })).toBe(
          true,
        );
        expect(await alerts(page)).toEqual([SEVERAL_PEOPLE]);
        // Sending the same file again can't change it: no Try again, and the drop box stays for
        // another file.
        await expectSettled(() =>
          page.getByRole("button", { name: "Try again" }).count(),
        ).toBe(0);
        await expectSettled(() =>
          page.locator("[data-slot=export-drop]").count(),
        ).toBe(1);
        expect(await landed(page)).toBe("");
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`Add to memory pressed again and again sends the answer once, and the same paste again shows what it added, in ${engine}`, async () => {
      const server = new Server();
      const page = await open(server, "/memory/import", "Paste the answer");
      try {
        await page.getByLabel("Answer", { exact: true }).fill(ANSWER);
        await pressAtOnce(page, { button: "Add to memory" });
        expect(
          await shows(page, { text: "2 memories: 2 new.", present: true }),
        ).toBe(true);
        expect(
          sentTo(server, "POST", "/people/me/memory-imports"),
        ).toHaveLength(1);
        expect(server.memoryImports).toBe(1);

        // The same answer pasted and pressed again: the first press's key, and its answer shown.
        await page.getByLabel("Answer", { exact: true }).fill(ANSWER);
        await pressAtOnce(page, { button: "Add to memory" });
        await shows(page, { button: "Add to memory", disabled: true });
        expect(
          await shows(page, { text: "2 memories: 2 new.", present: true }),
        ).toBe(true);
        const keys = keysTo(server, "POST", "/people/me/memory-imports");
        expect(keys).toHaveLength(2);
        expect(new Set(keys).size).toBe(1);
        expect(server.memoryImports).toBe(1);
        expect(
          await shows(page, { text: "already known", present: false }, 0),
        ).toBe(true);
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`a project's answer pressed again and again is added once, in ${engine}`, async () => {
      const server = new Server();
      server.imports.set("aim_p", {
        id: "aim_p",
        status: "imported",
        source: "chatgpt",
        sourceName: "ChatGPT",
        fileName: EXPORT.name,
        sizeBytes: EXPORT.bytes,
        partBytes: 32 * 1024 * 1024,
        partCount: 1,
        maxFileBytes: 4 * 1024 ** 3,
        receivedParts: [1],
        createdAt: new Date().toISOString(),
        summary: gardenSummary("missing"),
      });
      const page = await open(
        server,
        "/settings/imports/aim_p/projects/bot-garden",
        "Paste the answer",
      );
      try {
        await page.getByLabel("Answer", { exact: true }).fill(PROJECT_ANSWER);
        await pressAtOnce(page, { button: "Add name and instructions" });
        await landedOn(page, "Import aim_p");
        expect(
          sentTo(
            server,
            "POST",
            "/assistant-imports/aim_p/projects/bot-garden/instructions",
          ),
        ).toHaveLength(1);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`Enterprise history's Connect, Sync now, hourly switch and Disconnect each pressed again and again are sent once, in ${engine}`, async () => {
      const server = new Server();
      const page = await open(
        server,
        "/admin/history-sync/claude-enterprise",
        "Connect",
      );
      const SYNC = "/import-syncs/claude-enterprise";
      try {
        await page.locator("#claude-enterprise-key").fill(CLAUDE_KEY);
        await pressAtOnce(page, { button: "Connect" });
        expect(await shows(page, { text: "Sync now", present: true })).toBe(
          true,
        );
        expect(sentTo(server, "PUT", SYNC)).toHaveLength(1);

        await pressAtOnce(page, { button: "Sync now" });
        expect(await shows(page, { text: "Syncing…", present: true })).toBe(
          true,
        );
        expect(sentTo(server, "POST", `${SYNC}/runs`)).toHaveLength(1);

        await pressAtOnce(page, { switchOf: "Sync every hour" });
        expect(
          await shows(page, { switchOf: "Sync every hour", checked: false }),
        ).toBe(true);
        expect(sentTo(server, "POST", `${SYNC}/pause`)).toHaveLength(1);
        expect(sentTo(server, "POST", `${SYNC}/resume`)).toHaveLength(0);

        // Disconnect is confirmed first; the confirming press is the one pressed again and again.
        await page.getByRole("button", { name: "Disconnect" }).click();
        await page.getByRole("dialog").waitFor();
        await pressAtOnce(page, { dialogButton: "Disconnect" });
        await landedOn(page, "Enterprise history");
        expect(sentTo(server, "DELETE", SYNC)).toHaveLength(1);
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);

    test(`Continue with pressed again and again changes the Bot once, in ${engine}`, async () => {
      const server = new Server();
      const page = await open(
        server,
        "/channel/conversation-lisbon",
        "General Assistant",
      );
      try {
        await page
          .getByRole("button", { name: /^Bot: General Assistant/ })
          .click();
        await page.getByRole("option", { name: /Trip Planner/ }).waitFor();
        await pressAtOnce(page, { option: "Trip Planner" });
        await page
          .getByRole("button", { name: /^Bot: Trip Planner\./ })
          .waitFor();
        expect(
          sentTo(server, "PATCH", "/conversations/conversation-lisbon"),
        ).toHaveLength(1);
        expect(server.bot).toBe("stock-agent");
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 30_000);
  }
});
