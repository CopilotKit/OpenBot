import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { parse } from "yaml";
import type {
  AiConnection,
  AiConnectionEntry,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  ConnectAiConnectionBody,
  ConnectAiConnectionResponse,
  DeleteAiConnectionResponse,
  DeletePersonalAiConnectionResponse,
  GetAiConnectionResponse,
  GetModelCatalogueResponse,
  GetPersonalAiConnectionResponse,
  ListAiConnectionsResponse,
  MakeAiConnectionDefaultResponse,
  ReplaceAiConnectionBody,
  ReplaceAiConnectionResponse,
  ReplacePersonalAiConnectionBody,
  ReplacePersonalAiConnectionResponse,
} from "@/lib/api/generated/models/models.zod";
import { expectSettled } from "../../tests/support/settled-read";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import {
  alerts,
  askFirst,
  confirmOf,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  type Press,
  pressUntil,
  type Shown,
  shoot,
  shows,
  style,
  THEMES,
  type Theme,
  timings,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A press on the AI connection's screens answers in the frame the server's answer lands in, and the
 * reading again goes on behind it.
 *
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up"): every write here
 * (switch the AI, disconnect it, connect or remove your own, connect another, make one the
 * default, disconnect one) waited for the server's answer and then for every AI connection, the
 * model catalogue and every conversation's choice to be read again, before the dialog said
 * Connected, closed, or the page moved on. Make default stayed as it was until both were in.
 *
 * So, with every read after the write held by the test:
 *
 * - a switch says Connected, a disconnect closes its dialog and the row says what is left, your own
 *   AI's dialog moves on, Connect another AI goes back to its list with the check, and Disconnect
 *   on a provider's page goes back to the list without it: each as soon as the server answered;
 * - Make default shows the connection as the default from the press, dimmed while the server has
 *   not answered, and keeps it with the read after it still out;
 * - each refusal leaves things as they were, and the page says the server's sentence.
 *
 * Never connected before the server says so: nothing here draws a connection the server hasn't
 * answered with.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/ai-connection-at-once-browser.test.tsx
 *
 * With OPENBOT_APP_TIMINGS=1 each press is also timed against a server that takes 1500 ms to save
 * and 1500 ms to read. With OPENBOT_APP_SHOTS=<dir> each screen is saved, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const SHOTS = process.env.OPENBOT_APP_SHOTS;

const CURRENT = `${ORGANIZATION}/ai-connection`;
const LIST = `${ORGANIZATION}/ai-connections`;
const PERSONAL = `${ORGANIZATION}/people/me/ai-connection`;
const MODEL_CATALOGUE = `${ORGANIZATION}/model-catalogue`;

type Example = { value: Record<string, unknown> };
type Problem = Record<string, unknown> & { status: number; detail: string };
const spec = parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
    "utf8",
  ),
) as {
  components: {
    examples: Record<string, Example>;
    responses: Record<
      string,
      {
        content: {
          "application/problem+json": { examples: Record<string, Example> };
        };
      }
    >;
  };
};
function example(name: string): Record<string, unknown> {
  const found = spec.components.examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${name} example`);
  return structuredClone(found);
}
function problem(response: string, name: string): Problem {
  const found =
    spec.components.responses[response]?.content["application/problem+json"]
      .examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${response} ${name} example`);
  return structuredClone(found) as Problem;
}
/** The server's own refusals, word for word from the spec. */
const KEY_REFUSED = problem("AiConnectionRefused", "keyRefused");
const NOT_READY = problem("AiConnectionNotReady", "notReady");
const ADMIN_ONLY: Problem = {
  type: "https://open.bot/errors/forbidden",
  title: "Only an administrator can do this.",
  status: 403,
  detail: "Only an admin can change the AI connection.",
  code: "FORBIDDEN",
  category: "permission",
  retryable: false,
  requestId: "req_test",
  traceId: "trace_test",
};

const GOOD_KEY = "sk-good-key";

const OPENAI_KEY: AiConnection = GetAiConnectionResponse.parse({
  ...example("AiConnectionExample"),
  provider: "openai",
  saved: [{ provider: "openai", login: "api-key", endpointHost: null }],
}) as AiConnection;

function entry(
  provider: "openai" | "anthropic",
  isDefault: boolean,
): AiConnectionEntry {
  return ConnectAiConnectionResponse.parse({
    ...example("AiConnectionEntryExample"),
    id: provider,
    provider,
    isDefault,
  }) as AiConnectionEntry;
}

const json = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers:
      status >= 400 ? { "content-type": "application/problem+json" } : {},
  });

/**
 * One OpenBot's server, as these screens ask it, answering at the spec's addresses and shapes. A
 * write changes what later reads say, as the real server's does.
 */
class Server extends HeldServer {
  /** The organization's AI connection. */
  connection: AiConnection = OPENAI_KEY;
  /** The organization's connections, or null for a server from before several (404). */
  list: AiConnectionEntry[] | null = null;
  /** The person's own, or null where a person can't have one (404: not OpenBot Cloud). */
  personal: PersonalAiConnection | null = null;
  /** The next write is refused with this, as the server refuses it. */
  refusal: Problem | null = null;

  write(method: string, url: URL, body: unknown): Response | undefined {
    const path = url.pathname;
    if (this.refusal) {
      const refused = this.refusal;
      this.refusal = null;
      return json(refused.status, refused);
    }
    if (path === CURRENT && method === "PUT") {
      const input = ReplaceAiConnectionBody.parse(body);
      this.connection = ReplaceAiConnectionResponse.parse({
        ...OPENAI_KEY,
        provider: input.provider,
        login: input.login,
        saved: [
          ...OPENAI_KEY.saved,
          { provider: input.provider, login: input.login, endpointHost: null },
        ],
        changedAt: "2026-12-06T09:00:00.000Z",
      }) as AiConnection;
      return json(200, this.connection);
    }
    if (path === CURRENT && method === "DELETE") {
      this.connection = DeleteAiConnectionResponse.parse(
        example("AiConnectionDisconnectedExample"),
      ) as AiConnection;
      return json(200, this.connection);
    }
    if (path === PERSONAL && method === "PUT" && this.personal) {
      const input = ReplacePersonalAiConnectionBody.parse(body);
      this.personal = ReplacePersonalAiConnectionResponse.parse({
        ...this.personal,
        connection: {
          ...(example("PersonalAiConnectionExample").connection as object),
          provider: input.provider,
          login: input.login,
        },
        uses: "personal",
      }) as PersonalAiConnection;
      return json(200, this.personal);
    }
    if (path === PERSONAL && method === "DELETE" && this.personal) {
      this.personal = DeletePersonalAiConnectionResponse.parse(
        example("PersonalAiConnectionOrganizationExample"),
      ) as PersonalAiConnection;
      return json(200, this.personal);
    }
    if (path === LIST && method === "POST" && this.list) {
      const input = ConnectAiConnectionBody.parse(body);
      const saved = ConnectAiConnectionResponse.parse({
        id: input.provider,
        provider: input.provider,
        login: input.login,
        model: input.model ?? null,
        endpointHost: input.baseUrl ? new URL(input.baseUrl).host : null,
        isDefault: this.list.length === 0,
        ready: true,
        problem: null,
        connectedAt: "2026-12-06T09:00:00.000Z",
      }) as AiConnectionEntry;
      this.list = [...this.list.filter((one) => one.id !== saved.id), saved];
      return json(201, saved);
    }
    const made = /\/ai-connections\/([^/]+)\/make-default$/.exec(path);
    if (made && method === "POST" && this.list) {
      this.list = this.list.map((one) => ({
        ...one,
        isDefault: one.id === made[1],
      }));
      const now = this.list.find((one) => one.id === made[1]);
      return json(200, MakeAiConnectionDefaultResponse.parse(now));
    }
    const removed = /\/ai-connections\/([^/]+)$/.exec(path);
    if (removed && method === "DELETE" && this.list) {
      this.list = this.list.filter((one) => one.id !== removed[1]);
      return new Response(null, { status: 204 });
    }
    return undefined;
  }

  read(url: URL): Response | undefined {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ edition: "team" });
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
    if (path === CURRENT)
      return json(200, GetAiConnectionResponse.parse(this.connection));
    if (path === PERSONAL)
      return this.personal
        ? json(200, GetPersonalAiConnectionResponse.parse(this.personal))
        : json(404, { detail: "Not found." });
    if (path === LIST)
      return this.list
        ? json(
            200,
            ListAiConnectionsResponse.parse({
              connections: this.list,
              signIns: [],
              nextCursor: null,
            }),
          )
        : json(404, { detail: "Not found." });
    if (path === MODEL_CATALOGUE)
      return json(
        200,
        GetModelCatalogueResponse.parse({
          provider: "openai",
          source: "openai",
          exposure: "allowed",
          default: "gpt-6.1-terra",
          models: [
            { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", vendor: "openai" },
          ],
          choosable: false,
          listed: true,
          imageModels: [],
          imageModel: null,
        }),
      );
    if (path === `${ORGANIZATION}/people/me/preferences`)
      return json(200, {
        messageListEmphasis: "thread",
        selfHostBannerDismissed: false,
        narration: null,
        skin: "openbot",
        proactive: "on",
      });
    return undefined;
  }
}

/** One organization AI, connected as an OpenAI key, from a server before several (Settings' one row). */
const oneRow = () => new Server();
/** OpenBot Cloud: the person's own Anthropic key, ahead of the organization's OpenAI. */
function cloud() {
  const server = new Server();
  server.personal = GetPersonalAiConnectionResponse.parse(
    example("PersonalAiConnectionExample"),
  ) as PersonalAiConnection;
  return server;
}
/** Several: OpenAI the default, Anthropic beside it. */
function several() {
  const server = new Server();
  server.list = [entry("openai", true), entry("anthropic", false)];
  return server;
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("ai-connection-at-once.fixture.tsx");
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

function browserFor(engine: string): Browser {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
}

/** Settings → AI providers, answered by `server`, once `ready` is drawn. */
function settings(
  engine: string,
  server: Server,
  ready: string,
  theme: Theme = "light",
) {
  return openScreen({
    browser: browserFor(engine),
    script,
    server,
    path: "/settings/providers",
    ready,
    theme,
  });
}

/** A press, then the dialog or page it opened, styled so the next press reaches it. */
async function open(page: Page, name: RegExp | string, role = "button") {
  await page
    .getByRole(role as "button", { name })
    .first()
    .click();
  await style(page);
  await still(page);
}

/** The one row's dialog at the key form for Anthropic. */
async function switchToAnthropic(page: Page) {
  await open(page, /OpenAI.*Uses your OpenAI API key\./);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Change", exact: true }).click();
  await dialog.getByRole("button", { name: /^Anthropic/ }).click();
  await dialog.getByLabel("Anthropic API key").fill(GOOD_KEY);
  await style(page);
}

/** Your AI's dialog at the key form for OpenAI. */
async function yourAiToOpenAi(page: Page) {
  await open(page, /^Anthropic.*Uses your Anthropic API key\./);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Change", exact: true }).click();
  await dialog.getByRole("button", { name: /^OpenAI/ }).click();
  await dialog.getByRole("tab", { name: "Use an API key" }).click();
  await dialog.getByLabel("OpenAI API key").fill(GOOD_KEY);
  await style(page);
}

/** Connect another AI, at Google Gemini's key. */
async function connectGemini(page: Page) {
  await open(page, "Connect another AI", "link");
  await page.getByText("Choose another AI").first().waitFor();
  const chooser = page.locator("[data-ai-chooser]");
  await chooser.getByRole("button", { name: /^Google Gemini/ }).click();
  await chooser.getByLabel("Google Gemini API key").fill(GOOD_KEY);
  await style(page);
}

/** Anthropic's page, from the list. */
async function anthropicPage(page: Page) {
  await open(page, /^Anthropic/, "link");
  await page.getByText("Make it the default").first().waitFor();
  await style(page);
  await still(page);
}

const RELEASED_WITHIN = 4_000;

describe.skipIf(!asked)("a press on the AI connection answers at once", () => {
  for (const engine of engines) {
    test(`switching the AI says Connected once the server answered, with the reads after it held, in ${engine}`, async () => {
      const server = oneRow();
      const page = await settings(engine, server, "Uses your OpenAI API key.");
      try {
        await switchToAnthropic(page);
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { button: "Connect" },
          { text: "Connected to Anthropic", present: true },
          RELEASED_WITHIN,
        );
        console.log(
          `[${engine}] switch: Connected shown in ${ms.toFixed(0)} ms`,
        );
        expect(ms).toBeLessThan(RELEASED_WITHIN);
        // The row under the dialog names the new provider: the server's answer, not a guess.
        expect(server.connection.provider).toBe("anthropic");
        await page.getByRole("button", { name: "Done" }).click();
        expect(
          await shows(page, {
            text: "Uses your Anthropic API key.",
            present: true,
          }),
        ).toBe(true);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a key the server refuses changes nothing and says why, in ${engine}`, async () => {
      const server = oneRow();
      const page = await settings(engine, server, "Uses your OpenAI API key.");
      try {
        await switchToAnthropic(page);
        server.refusal = KEY_REFUSED;
        await page.getByRole("button", { name: "Connect" }).click();
        await page.getByRole("dialog").getByRole("alert").waitFor();
        expect(await alerts(page)).toContain(KEY_REFUSED.detail);
        await expectSettled(() =>
          page.getByLabel("Anthropic API key").inputValue(),
        ).toBe(GOOD_KEY);
        expect(server.connection.provider).toBe("openai");
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`disconnecting closes the dialog once the server answered, with the reads after it held, in ${engine}`, async () => {
      const server = oneRow();
      const page = await settings(engine, server, "Uses your OpenAI API key.");
      try {
        await open(page, /OpenAI.*Uses your OpenAI API key\./);
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { button: "Disconnect" },
          { text: "Not chosen yet", present: true },
          RELEASED_WITHIN,
        );
        console.log(
          `[${engine}] disconnect: row says so in ${ms.toFixed(0)} ms`,
        );
        expect(ms).toBeLessThan(RELEASED_WITHIN);
        // Closed, its fade done, with the reads still held.
        await page.getByRole("dialog").waitFor({ state: "detached" });
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a disconnect the server refuses keeps the dialog and says why, in ${engine}`, async () => {
      const server = oneRow();
      const page = await settings(engine, server, "Uses your OpenAI API key.");
      try {
        await open(page, /OpenAI.*Uses your OpenAI API key\./);
        server.refusal = ADMIN_ONLY;
        await page.getByRole("button", { name: "Disconnect" }).click();
        await page.getByRole("dialog").getByRole("alert").waitFor();
        expect(await alerts(page)).toContain(ADMIN_ONLY.detail);
        expect(
          await shows(page, { button: "Disconnect", disabled: false }),
        ).toBe(true);
        expect(server.connection.provider).toBe("openai");
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`your own AI: connecting says Connected and removing closes, once the server answered, in ${engine}`, async () => {
      const server = cloud();
      const page = await settings(
        engine,
        server,
        "Uses your Anthropic API key.",
      );
      try {
        await yourAiToOpenAi(page);
        server.reads = deferred();
        const connected = await pressUntil(
          page,
          { button: "Connect" },
          { text: "Connected to OpenAI", present: true },
          RELEASED_WITHIN,
        );
        console.log(
          `[${engine}] your AI: Connected shown in ${connected.toFixed(0)} ms`,
        );
        expect(connected).toBeLessThan(RELEASED_WITHIN);
        server.releaseAll();
        server.reads = null;
        await page.getByRole("button", { name: "Done" }).click();

        await open(page, /^OpenAI.*Uses your OpenAI API key\./);
        server.reads = deferred();
        const removed = await pressUntil(
          page,
          { button: "Remove" },
          { text: "Your organization's AI", present: true },
          RELEASED_WITHIN,
        );
        console.log(
          `[${engine}] your AI: removed shown in ${removed.toFixed(0)} ms`,
        );
        expect(removed).toBeLessThan(RELEASED_WITHIN);
        expect(server.personal?.uses).toBe("organization");
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a removal of your own AI the server refuses keeps it and says why, in ${engine}`, async () => {
      const server = cloud();
      const page = await settings(
        engine,
        server,
        "Uses your Anthropic API key.",
      );
      try {
        await open(page, /^Anthropic.*Uses your Anthropic API key\./);
        server.refusal = ADMIN_ONLY;
        await page.getByRole("button", { name: "Remove" }).click();
        await page.getByRole("dialog").getByRole("alert").waitFor();
        expect(await alerts(page)).toContain(ADMIN_ONLY.detail);
        expect(await shows(page, { button: "Remove", disabled: false })).toBe(
          true,
        );
        expect(server.personal?.uses).toBe("personal");
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Connect another AI goes back to its list with the check once the server answered, in ${engine}`, async () => {
      const server = several();
      const page = await settings(engine, server, "Connect another AI");
      try {
        await connectGemini(page);
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { button: "Connect" },
          { text: "Google Gemini is connected.", present: true },
          RELEASED_WITHIN,
        );
        console.log(
          `[${engine}] connect another: check shown in ${ms.toFixed(0)} ms`,
        );
        expect(ms).toBeLessThan(RELEASED_WITHIN);
        // The check is on the row the server answered with, while its list is still being read.
        const gemini = page
          .locator("[data-ai-chooser]")
          .getByRole("button", { name: /^Google Gemini/ });
        await expectSettled(() =>
          gemini.getByRole("img", { name: "Connected" }).count(),
        ).toBe(1);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a connection the server refuses connects nothing and says why, in ${engine}`, async () => {
      const server = several();
      const page = await settings(engine, server, "Connect another AI");
      try {
        await connectGemini(page);
        server.refusal = KEY_REFUSED;
        await page.getByRole("button", { name: "Connect" }).click();
        await page.locator("[data-ai-chooser]").getByRole("alert").waitFor();
        expect(await alerts(page)).toContain(KEY_REFUSED.detail);
        await expectSettled(() =>
          page
            .locator("[data-ai-chooser]")
            .getByRole("img", { name: "Connected" })
            .count(),
        ).toBe(0);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Make default shows it as the default from the press and keeps it, in ${engine}`, async () => {
      const server = several();
      const page = await settings(engine, server, "Connect another AI");
      try {
        await anthropicPage(page);
        server.writes = deferred();
        server.reads = deferred();
        const ms = await pressUntil(
          page,
          { button: "Make default" },
          { text: "Bots use it when nobody picked a model.", present: true },
        );
        console.log(`[${engine}] make default: shown in ${ms.toFixed(1)} ms`);
        expect(ms).toBeLessThan(100);
        expect(await shows(page, { button: "Make default", count: 0 }, 0)).toBe(
          true,
        );
        // Not saved yet, and nothing else on the page can be pressed until it is.
        expect(
          await shows(page, { button: "Disconnect", disabled: true }, 0),
        ).toBe(true);
        // The server answers; the read after it is still out, and it stays the default.
        server.writes.release();
        expect(
          await shows(page, { button: "Disconnect", disabled: false }),
        ).toBe(true);
        // Still with the reads after the write held: that hold is what this step checks.
        await still(page, { heldReads: true });
        expect(
          await shows(
            page,
            { text: "Bots use it when nobody picked a model.", present: true },
            0,
          ),
        ).toBe(true);
        server.reads.release();
        server.reads = null;
        await still(page);
        expect(await shows(page, { button: "Make default", count: 0 }, 0)).toBe(
          true,
        );
        expect(await alerts(page)).toEqual([]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Make default the server refuses goes back and says why, in ${engine}`, async () => {
      const server = several();
      const page = await settings(engine, server, "Connect another AI");
      try {
        await anthropicPage(page);
        server.writes = deferred();
        server.refusal = NOT_READY;
        const ms = await pressUntil(
          page,
          { button: "Make default" },
          { text: "Bots use it when nobody picked a model.", present: true },
        );
        expect(ms).toBeLessThan(100);
        server.writes.release();
        // Back as it was: not the default, its button there to press again.
        expect(
          await shows(page, { button: "Make default", disabled: false }),
        ).toBe(true);
        expect(
          await shows(
            page,
            { text: "Bots use it when nobody picked a model.", present: false },
            0,
          ),
        ).toBe(true);
        expect(await alerts(page)).toContain(NOT_READY.detail);
        expect(
          server.list?.find((one) => one.id === "anthropic")?.isDefault,
        ).toBe(false);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`Disconnect on a provider's page goes back to the list without it once the server removed it, in ${engine}`, async () => {
      const server = several();
      const page = await settings(engine, server, "Connect another AI");
      try {
        await anthropicPage(page);
        server.writes = deferred();
        // Disconnect asks first, and the confirm's Disconnect is the press that answers at once.
        await askFirst(page, "Disconnect");
        // Never gone before the server removed it: the button waits, the page stays.
        expect(
          await pressUntil(page, confirmOf("Disconnect"), {
            button: "Disconnecting…",
            disabled: true,
          }),
        ).toBeLessThan(100);
        expect(
          await shows(page, { text: "Make it the default", present: true }, 0),
        ).toBe(true);
        server.reads = deferred();
        server.writes.release();
        expect(
          await shows(
            page,
            { text: "Connect another AI", present: true },
            RELEASED_WITHIN,
          ),
        ).toBe(true);
        expect(new URL(page.url()).pathname).toBe("/settings/providers");
        expect(
          await shows(page, { text: "Anthropic API key", present: false }, 0),
        ).toBe(true);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test(`a Disconnect the server refuses stays on the page and says why, in ${engine}`, async () => {
      const server = several();
      const page = await settings(engine, server, "Connect another AI");
      try {
        await anthropicPage(page);
        server.refusal = ADMIN_ONLY;
        await askFirst(page, "Disconnect");
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Disconnect" })
          .click();
        // Said in the confirm, which stays open.
        await page.getByRole("dialog").getByRole("alert").waitFor();
        expect(await alerts(page)).toContain(ADMIN_ONLY.detail);
        expect(
          await shows(page, { button: "Disconnect", disabled: false }),
        ).toBe(true);
        expect(server.list?.map((one) => one.id)).toEqual([
          "openai",
          "anthropic",
        ]);
      } finally {
        server.releaseAll();
        await page.close();
      }
    }, 60_000);

    test.skipIf(!timings)(
      `timed against a slow server, in ${engine}`,
      async () => {
        const runs: [
          string,
          () => Server,
          string,
          (page: Page) => Promise<void>,
          Press,
          Shown,
        ][] = [
          [
            "Switch: Connected shown",
            oneRow,
            "Uses your OpenAI API key.",
            switchToAnthropic,
            { button: "Connect" },
            { text: "Connected to Anthropic", present: true },
          ],
          [
            "Disconnect: row says so",
            oneRow,
            "Uses your OpenAI API key.",
            (page) => open(page, /OpenAI.*Uses your OpenAI API key\./),
            { button: "Disconnect" },
            { text: "Not chosen yet", present: true },
          ],
          [
            "Your AI: Connected shown",
            cloud,
            "Uses your Anthropic API key.",
            yourAiToOpenAi,
            { button: "Connect" },
            { text: "Connected to OpenAI", present: true },
          ],
          [
            "Your AI: removed",
            cloud,
            "Uses your Anthropic API key.",
            (page) => open(page, /^Anthropic.*Uses your Anthropic API key\./),
            { button: "Remove" },
            { text: "Your organization's AI", present: true },
          ],
          [
            "Connect another AI: check shown",
            several,
            "Connect another AI",
            connectGemini,
            { button: "Connect" },
            { text: "Google Gemini is connected.", present: true },
          ],
          [
            "Make default: shown as default",
            several,
            "Connect another AI",
            anthropicPage,
            { button: "Make default" },
            { text: "Bots use it when nobody picked a model.", present: true },
          ],
          [
            "Make default: saved (solid)",
            several,
            "Connect another AI",
            anthropicPage,
            { button: "Make default" },
            { button: "Disconnect", disabled: false, count: 1 },
          ],
          [
            "Disconnect one: back on the list without it",
            several,
            "Connect another AI",
            // Timed from the confirm's Disconnect: the page's own only asks.
            async (page) => {
              await anthropicPage(page);
              await askFirst(page, "Disconnect");
            },
            confirmOf("Disconnect"),
            { text: "Connect another AI", present: true },
          ],
        ];
        for (const [name, make, ready, before, press, shown] of runs) {
          const server = make();
          const page = await settings(engine, server, ready);
          try {
            await before(page);
            server.latency = 1_500;
            // "Saved" is the button back after the press: wait for it to go first.
            const ms =
              name === "Make default: saved (solid)"
                ? await (async () => {
                    const start = Date.now();
                    await page
                      .getByRole("button", { name: "Make default" })
                      .click();
                    await shows(
                      page,
                      { button: "Disconnect", disabled: true },
                      1_000,
                    );
                    await shows(page, shown, 10_000);
                    return Date.now() - start;
                  })()
                : await pressUntil(page, press, shown, 10_000);
            console.log(`[timing ${engine}] ${name}: ${ms.toFixed(0)} ms`);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
      },
      240_000,
    );

    test.skipIf(!SHOTS)(
      `screenshots of each screen, light and dark, in ${engine}`,
      async () => {
        for (const theme of THEMES) {
          const name = (screen: string) => `ai-${screen}-${engine}-${theme}`;
          {
            const server = oneRow();
            const page = await settings(
              engine,
              server,
              "Uses your OpenAI API key.",
              theme,
            );
            try {
              await shoot(page, name("row"));
              await open(page, /OpenAI.*Uses your OpenAI API key\./);
              await shoot(page, name("dialog"));
              await page.getByRole("button", { name: "Cancel" }).click();
              await still(page);
              await switchToAnthropic(page);
              await shoot(page, name("dialog-key"));
              await page.getByRole("button", { name: "Connect" }).click();
              await page.getByText("Connected to Anthropic").waitFor();
              await shoot(page, name("dialog-connected"));
              await page.getByRole("button", { name: "Done" }).click();
              await still(page);
              await shoot(page, name("row-after"));
            } finally {
              server.releaseAll();
              await page.close();
            }
          }
          {
            const server = cloud();
            const page = await settings(
              engine,
              server,
              "Uses your Anthropic API key.",
              theme,
            );
            try {
              await shoot(page, name("your-ai"));
              await open(page, /^Anthropic.*Uses your Anthropic API key\./);
              await shoot(page, name("your-ai-dialog"));
              await page.getByRole("button", { name: "Remove" }).click();
              await page.getByText("Your organization's AI").waitFor();
              await still(page);
              await shoot(page, name("your-ai-removed"));
            } finally {
              server.releaseAll();
              await page.close();
            }
          }
          {
            const server = several();
            const page = await settings(
              engine,
              server,
              "Connect another AI",
              theme,
            );
            try {
              await shoot(page, name("list"));
              await connectGemini(page);
              await shoot(page, name("connect-another"));
              await page.getByRole("button", { name: "Connect" }).click();
              await page.getByText("Google Gemini is connected.").waitFor();
              await still(page);
              await shoot(page, name("connect-another-checked"));
            } finally {
              server.releaseAll();
              await page.close();
            }
          }
          {
            const server = several();
            const page = await settings(
              engine,
              server,
              "Connect another AI",
              theme,
            );
            try {
              await anthropicPage(page);
              await shoot(page, name("provider"));
              server.writes = deferred();
              await page.getByRole("button", { name: "Make default" }).click();
              await shows(page, { button: "Make default", count: 0 });
              await shoot(page, name("provider-default-pending"));
              server.writes.release();
              server.writes = null;
              await shows(page, { button: "Disconnect", disabled: false });
              await still(page);
              await shoot(page, name("provider-default"));
              server.refusal = NOT_READY;
              await page.goto(page.url().replace("/anthropic", "/openai"));
              await page.getByText("Make it the default").first().waitFor();
              await style(page);
              await page.getByRole("button", { name: "Make default" }).click();
              await page.getByRole("alert").first().waitFor();
              await still(page);
              await shoot(page, name("provider-default-refused"));
            } finally {
              server.releaseAll();
              await page.close();
            }
          }
        }
      },
      240_000,
    );
  }
});
