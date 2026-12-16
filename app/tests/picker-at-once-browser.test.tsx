import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { parse } from "yaml";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { GetModelCatalogueResponse } from "@/lib/api/generated/models/models.zod";
import { bundle } from "./artifacts-screens.harness";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import {
  AT_ONCE_MS,
  type Deferred,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  ORIGIN,
  openScreen,
  shots,
  style,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * The model picker draws at once from the last list this browser saw, and refreshes it quietly.
 *
 * FOUND LIVE (13 Dec 2026, "model selector on main web page takes seconds to load now - inspires
 * dis confidence in just shooting a query"): home drew its message box and left the model picker
 * out until the model catalogue answered, and on OpenBot Cloud one answer in ten took over a second.
 * Cursor keeps its model list cached and refreshes it, rather than waiting on it.
 *
 * So, on home's own queries and query client, with the person's kept lists put back as the signed-in
 * gate puts them back (lib/persisted-reads.ts):
 *
 * - opened again with the catalogue's answer held, the picker is there at once, on the model it was
 *   on, and the catalogue is still asked; its answer, once let go, replaces what was drawn;
 * - another person on the same browser is never shown it, and after Sign out nobody is.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/picker-at-once-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> the box is saved while the catalogue is held and once it answered.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const CATALOGUE = `${ORGANIZATION}/model-catalogue`;
const BOTS = `${ORGANIZATION}/bots`;
/** The trigger: its name starts with what it runs on ("Model: GPT-6.1 Terra · Medium"). */
const PICKER = /^Model: /;

const spec = parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
    "utf8",
  ),
) as { components: { examples: Record<string, { value: unknown }> } };
/** The spec's own catalogue: three models an admin allowed, GPT-6.1 Terra the default. */
const LISTED = GetModelCatalogueResponse.parse(
  structuredClone(spec.components.examples.ModelCatalogueExample?.value),
);
/** The same catalogue once a newer model is the default. */
const NEWER = GetModelCatalogueResponse.parse({
  ...LISTED,
  default: "gpt-6.2-sol",
  models: [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" },
    ...LISTED.models,
  ],
});

const ASSISTANT = {
  ...getGetBotResponseMock().bot,
  id: "assistant",
  name: "Assistant",
  hidden: false,
  mine: true,
  defaultModel: null,
};

/** The server: the catalogue's answer held when the test says, and each catalogue read counted. */
class Server extends HeldServer {
  catalogue = LISTED;
  /** The catalogue's reads wait for this, when set; every other read answers. */
  catalogueHeld: Deferred | null = null;
  catalogueAsked = 0;

  write() {
    return undefined;
  }

  override async answer(
    method: string,
    url: URL,
    body: string | null,
    headers?: Record<string, string>,
    bytes?: Buffer | null,
  ) {
    if (url.pathname === CATALOGUE) {
      this.catalogueAsked += 1;
      if (this.catalogueHeld) await this.catalogueHeld.promise;
    }
    return super.answer(method, url, body, headers, bytes);
  }

  read(url: URL) {
    if (url.pathname === CATALOGUE) return Response.json(this.catalogue);
    if (url.pathname === BOTS)
      return answerBotsList(
        url.href,
        { method: "GET" },
        {
          visible: [ASSISTANT],
        },
      );
    return undefined;
  }

  override releaseAll() {
    super.releaseAll();
    this.catalogueHeld?.release();
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("picker-at-once.fixture.tsx");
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

/** The box as it looks now, saved to `OPENBOT_APP_SHOTS` when it is set, the catalogue maybe still held. */
async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page, { heldReads: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** All models' trigger opens a searchable list: a combobox. */
const picker = (page: Page) => page.getByRole("combobox", { name: PICKER });

/**
 * Whether this browser has kept the person's lists yet, in IndexedDB (lib/kept-reads-store.ts): they
 * are saved a second after a change.
 */
const kept = (page: Page, person: string) =>
  page.waitForFunction(
    async (key) => {
      const database = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open("openbot-kept-reads");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      });
      if (!database?.objectStoreNames.contains("reads")) {
        database?.close();
        return false;
      }
      const value = await new Promise<unknown>((resolve) => {
        const request = database
          .transaction("reads")
          .objectStore("reads")
          .get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(undefined);
      });
      database.close();
      return typeof value === "string" && value.includes("gpt-6.1-terra");
    },
    `openbot-reads:${person}`,
    { polling: 250 },
  );

/** The picker, on the model named, as soon as it is drawn; `within` bounds how soon. */
const pickerOn = (page: Page, model: string, within?: number) =>
  page
    .getByRole("combobox", { name: new RegExp(`^Model: ${model}`) })
    .waitFor(within === undefined ? {} : { timeout: within });

/** The page opened again, as a person coming back to OpenBot opens it, with the catalogue held. */
async function openAgain(page: Page, server: Server, person = "sam") {
  server.catalogueHeld = deferred();
  const before = server.catalogueAsked;
  await page.goto(`${ORIGIN}/?person=${person}`);
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  return before;
}

describe.skipIf(!asked)("the model picker draws at once", () => {
  for (const engine of engines) {
    const browser = () => {
      const found = browsers.find(([name]) => name === engine)?.[1];
      if (!found) throw new Error(`no ${engine}`);
      return found;
    };

    test(`from the last list this browser saw, while the catalogue's answer is still out, in ${engine}`, async () => {
      const server = new Server();
      const page = await openScreen({
        browser: browser(),
        script,
        server,
        path: "/?person=sam",
        ready: "Sign out",
      });
      await pickerOn(page, "GPT-6\\.1 Terra");
      await kept(page, "sam");

      // Opened again with the catalogue held: the picker is there, on the same model, at once.
      server.catalogue = NEWER;
      const before = await openAgain(page, server);
      // clock: the catalogue is held for the whole test; drawn from the server, it never shows here.
      await pickerOn(page, "GPT-6\\.1 Terra", AT_ONCE_MS);
      await shoot(page, `picker-at-once-held-${engine}`);
      // And the catalogue is still asked, behind it.
      expect(server.catalogueAsked).toBeGreaterThan(before);

      // Its answer replaces what was drawn: the newer default.
      server.catalogueHeld?.release();
      await pickerOn(page, "GPT-6\\.2 Sol");
      await shoot(page, `picker-at-once-answered-${engine}`);
      await page.close();
    });

    test(`for nobody else on this browser, and for nobody after Sign out, in ${engine}`, async () => {
      const server = new Server();
      const page = await openScreen({
        browser: browser(),
        script,
        server,
        path: "/?person=sam",
        ready: "Sign out",
      });
      await picker(page).waitFor();
      await kept(page, "sam");

      // Somebody else signs in on this browser: nothing of Sam's is drawn for them.
      await openAgain(page, server, "alex");
      await page.waitForTimeout(AT_ONCE_MS);
      // at once: what is proven is that nothing was drawn while the catalogue is held, at this moment.
      expect(await picker(page).count()).toBe(0);
      server.catalogueHeld?.release();
      await picker(page).waitFor();

      // Sam signs out: what was kept for them is gone, and nothing is drawn before the server answers.
      await openAgain(page, server, "sam");
      // clock: the catalogue is held; only Sam's kept list can draw the picker in this time.
      await picker(page).waitFor({ timeout: AT_ONCE_MS });
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("status").waitFor();
      expect(
        await page.evaluate(() =>
          Object.keys(window.localStorage).filter((key) =>
            key.startsWith("openbot-reads:"),
          ),
        ),
      ).toEqual([]);
      server.catalogueHeld?.release();
      await openAgain(page, server, "sam");
      await page.waitForTimeout(AT_ONCE_MS);
      // at once: what is proven is that nothing was drawn while the catalogue is held, at this moment.
      expect(await picker(page).count()).toBe(0);
      server.releaseAll();
      await page.close();
    });
  }
});
