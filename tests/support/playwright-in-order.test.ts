import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectionOf, IN_ORDER, inOrder } from "./playwright-in-order";

const ROOT = join(import.meta.dir, "..", "..");

/**
 * What a matcher that waits inside itself does to messages sent one an immediate: the first of a
 * batch lets the test go on, the test sends a message and waits for it with `wait`, and the second
 * of the batch, sent before it, is still queued. The messages, in the order they arrived.
 */
async function arrivals(
  send: (deliver: (message: string) => void) => (message: string) => void,
  wait: (promise: Promise<unknown>) => Promise<unknown>,
): Promise<string[]> {
  const arrived: string[] = [];
  let goOn!: () => void;
  const gate = new Promise<void>((done) => {
    goOn = done;
  });
  let answered!: () => void;
  const answer = new Promise<void>((done) => {
    answered = done;
  });
  const post = send((message) => {
    arrived.push(message);
    if (message === "first") goOn();
    if (message === "third") answered();
  });
  post("first");
  post("second");
  await gate;
  // The test goes on in the first message's microtasks, with the second still queued.
  post("third");
  await wait(answer);
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => setImmediate(done));
  return arrived;
}

/** One immediate a message, as playwright-core's inprocess.ts sends them. */
const eachInItsOwnImmediate =
  (deliver: (message: string) => void) => (message: string) =>
    setImmediate(() => deliver(message));

const resolves = (promise: Promise<unknown>) =>
  expect(promise).resolves.toBeUndefined();

describe("Playwright's in-process messages", () => {
  test("arrive in the order sent when a matcher runs the event loop inside itself", async () => {
    expect(await arrivals(inOrder, resolves)).toEqual([
      "first",
      "second",
      "third",
    ]);
  });

  test("the cause, in this bun: one immediate a message, a matcher that waits inside itself takes the newest first", async () => {
    // When this fails, bun no longer runs the event loop inside `.resolves` (bun's #44833 shipped):
    // then scripts/browser-matchers.test.ts can go, and this test with it.
    expect(await arrivals(eachInItsOwnImmediate, resolves)).toEqual([
      "first",
      "third",
      "second",
    ]);
    // A plain await waits in the loop's own turn and keeps them in order.
    expect(
      await arrivals(eachInItsOwnImmediate, async (promise) => {
        await promise;
      }),
    ).toEqual(["first", "second", "third"]);
  });

  test("are kept in order in this process's Playwright, by the preload", async () => {
    const { client } = connectionOf(await import("playwright-core"));
    expect(client[IN_ORDER]).toBe(true);
  });

  test("every bunfig.toml's preload keeps them in order", () => {
    for (const [bunfig, path] of [
      ["bunfig.toml", "./tests/support/playwright-in-order-preload.ts"],
      ["app/bunfig.toml", "../tests/support/playwright-in-order-preload.ts"],
      [
        "desktop/bunfig.toml",
        "../tests/support/playwright-in-order-preload.ts",
      ],
      [
        "extension/bunfig.toml",
        "../tests/support/playwright-in-order-preload.ts",
      ],
    ] as const)
      expect({
        bunfig,
        preloads: readFileSync(join(ROOT, bunfig), "utf8").includes(
          `"${path}"`,
        ),
      }).toEqual({ bunfig, preloads: true });
  });
});
