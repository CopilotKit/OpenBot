import { afterAll, beforeAll, describe } from "bun:test";
import {
  asked,
  engines,
  FakeServer,
  open,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";

/**
 * A throwaway probe, never merged: a pull request that adds only this real-browser test runs it in a
 * browser, in each engine its run selects, with no workflow edit.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/zz-probe-browser.test.tsx
 */
const LOOK = { width: 1440, height: 900, theme: "light" } as const;

beforeAll(async () => {
  if (asked) await start("what-if-handle.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("the probe", () => {
  for (const engine of engines)
    test(`opens the Audit row in ${engine}`, async () => {
      const page = await open(engine, LOOK, new FakeServer(), "/");
      try {
        await page.getByRole("button", { name: "Why?" }).waitFor();
        console.log(
          `PROBE RAN IN ${engine}: ${await page.evaluate(() => navigator.userAgent)}`,
        );
      } finally {
        await page.close();
      }
    }, 60_000);
});
