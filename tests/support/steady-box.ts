import { waitUntil } from "./wait-until";

/**
 * WHERE AN ELEMENT IS, ONCE IT HAS STOPPED MOVING: its bounding box, the same for two animation
 * frames running, as Playwright's own actions wait for before they press
 * (https://playwright.dev/docs/actionability, "Stable").
 *
 * A finger or a pointer sent to a point (`page.touchscreen`, `page.mouse`, Chromium's
 * `Input.dispatchTouchEvent`) goes to that point, with no element to wait for. Read from
 * `boundingBox()` while what holds the element is still being placed, the point is where it was,
 * not where it is. Seen in the model picker's touch test (#3602): its popup opened at one place and
 * moved to another a frame later, once its size was known, and a finger sent to where the slider
 * had been landed outside the popup, which closed it, so nothing was picked. Forty times in a
 * hundred under CI's load (run 48947002350). Every test that sends input to a point reads the
 * point here (`steady-box-guard.test.ts`).
 *
 * Null when the element has no box, as `boundingBox()` says. It has no clock of its own
 * (tests/support/wait-until.ts): what never holds still meets the test's own limit, and the wait
 * says where it last was.
 */
export async function steadyBox(target: Placed): Promise<Box | null> {
  let last = await target.boundingBox();
  const held = await waitUntil(
    async () => {
      await target.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      const now = await target.boundingBox();
      if (same(last, now)) return { box: now };
      last = now;
      return undefined;
    },
    () => `${String(target)} to stop moving (last at ${JSON.stringify(last)})`,
    { every: 0 },
  );
  return held.box;
}

export type Box = { x: number; y: number; width: number; height: number };

/**
 * What `steadyBox` reads: a Playwright Locator or ElementHandle, by shape, so that the app's and
 * OpenBot Desktop's own installs of playwright-core both fit.
 */
type Placed = {
  boundingBox(): Promise<Box | null>;
  evaluate(pageFunction: () => Promise<void>): Promise<unknown>;
};

function same(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}
