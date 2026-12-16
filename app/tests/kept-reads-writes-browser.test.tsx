import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { parse } from "yaml";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { GetModelCatalogueResponse } from "@/lib/api/generated/models/models.zod";
import { bundle } from "./artifacts-screens.harness";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

// It launches a browser and watches it for a while (scripts/test-timeouts.ts).
setDefaultTimeout(150_000);

/**
 * The person's kept lists are written to this browser's storage when one of them changes, and at no
 * other time.
 *
 * FOUND LIVE (16 Dec 2026, OpenBot Desktop 1.2.23 on OpenBot Cloud): WebKit's
 * `localstorage.sqlite3-wal` grew to 12.75 GB overnight, and about 20 MB a minute once cleared, with
 * the database itself at 3 MB. The kept lists (lib/persisted-reads.ts, since 1.2.22) were saved
 * through TanStack Query's `persistQueryClientSubscribe`, which saves on every change to ANY read in
 * the cache: the Computer's wheel polled each second, a task's progress, a streamed answer. So the
 * whole copy, with a new timestamp, was written about once a second for as long as the app was open,
 * whether a kept list had changed or not.
 *
 * Here, with a read polled every second and an answer streamed into the cache beside the kept ones,
 * the copy is written only when a kept list's answer is different from the one saved.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/kept-reads-writes-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** A whole idle minute, with the busy read polled every second: an idle app writes nothing in it. */
const WATCH_MS = 60_000;

const spec = parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
    "utf8",
  ),
) as { components: { examples: Record<string, { value: unknown }> } };
const LISTED = GetModelCatalogueResponse.parse(
  structuredClone(spec.components.examples.ModelCatalogueExample?.value),
);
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

class Server extends HeldServer {
  catalogue = LISTED;
  polled = 0;

  write() {
    return undefined;
  }

  read(url: URL) {
    if (url.pathname === `${ORGANIZATION}/model-catalogue`)
      return Response.json(this.catalogue);
    if (url.pathname === `${ORGANIZATION}/bots`)
      return answerBotsList(
        url.href,
        { method: "GET" },
        { visible: [ASSISTANT] },
      );
    if (url.pathname === `${ORGANIZATION}/apps`)
      return Response.json({ apps: [], nextCursor: null });
    if (url.pathname === `${ORGANIZATION}/busy`) {
      this.polled += 1;
      return Response.json({ at: Date.now() });
    }
    return undefined;
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("kept-reads-writes.fixture.tsx");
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

type Write = { key: string; bytes: number; where: string };

/**
 * Every write the page makes from now on to its storage, `localStorage` and IndexedDB both, wherever
 * the copy is kept: what is held to is how often it is written.
 */
async function countWrites(page: Page) {
  await page.evaluate(() => {
    const seen: { key: string; bytes: number; where: string }[] = [];
    (window as unknown as { writes: typeof seen }).writes = seen;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (this === window.localStorage)
        seen.push({
          key,
          bytes: new Blob([value]).size,
          where: "localStorage",
        });
      return set.call(this, key, value);
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      value: unknown,
      key?: IDBValidKey,
    ) {
      seen.push({
        key: String(key),
        bytes: typeof value === "string" ? new Blob([value]).size : 0,
        where: "IndexedDB",
      });
      return put.call(this, value, key);
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { writes: Write[] }).writes.splice(0),
    );
}

const kept = (writes: Write[]) =>
  writes.filter((write) => write.key.startsWith("openbot-reads:"));

/** The person's kept copy, wherever this browser keeps it, once it names `model`. */
const keptNames = (page: Page, model: string) =>
  page.waitForFunction(
    async ([key, model]) => {
      const inLocal = window.localStorage.getItem(key);
      if (inLocal?.includes(model)) return true;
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
      return typeof value === "string" && value.includes(model);
    },
    ["openbot-reads:sam", model] as const,
    { polling: 250 },
  );

describe.skipIf(!asked)(
  "the kept lists are written only when they change",
  () => {
    for (const engine of engines) {
      const browser = () => {
        const found = browsers.find(([name]) => name === engine)?.[1];
        if (!found) throw new Error(`no ${engine}`);
        return found;
      };

      test(`not while other reads poll and an answer streams, and once when the models change, in ${engine}`, async () => {
        const server = new Server();
        const page = await openScreen({
          browser: browser(),
          script,
          server,
          path: "/?person=sam",
          ready: "Stream an answer",
        });
        // The first copy, once the lists have answered.
        await keptNames(page, "gpt-6.1-terra");
        // Past the persister's one-second wait, so a save already due has landed before counting.
        await page.waitForTimeout(1_500);
        const writes = await countWrites(page);

        // Other reads busy: one polled every second, and an answer streamed into the cache.
        const polledBefore = server.polled;
        await page.getByRole("button", { name: "Stream an answer" }).click();
        // clock: what is measured is how often storage is written over this long, with the poll running.
        await page.waitForTimeout(WATCH_MS);
        const idle = await writes();
        const polls = server.polled - polledBefore;
        console.log(
          `[${engine}] ${polls} polls in ${WATCH_MS / 1000} s: ${kept(idle).length} writes of the kept lists, ${kept(idle).reduce((sum, write) => sum + write.bytes, 0)} bytes`,
        );
        expect(polls).toBeGreaterThanOrEqual(30);
        expect(kept(idle)).toEqual([]);

        // A kept list that does change is written, once.
        server.catalogue = NEWER;
        await page
          .getByRole("button", { name: "Read the models again" })
          .click();
        await keptNames(page, "gpt-6.2-sol");
        // clock: past the persister's one-second wait, so a second save, if any, would have landed.
        await page.waitForTimeout(2_000);
        expect(kept(await writes())).toHaveLength(1);
        // And the copy, tens of KB, is never a `localStorage` value: WebKit can't checkpoint one.
        expect(
          await page.evaluate(() =>
            Object.keys(window.localStorage).filter((key) =>
              key.startsWith("openbot-reads:"),
            ),
          ),
        ).toEqual([]);
        server.releaseAll();
        await page.close();
      });
    }
  },
);
