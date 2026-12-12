/**
 * Playwright's messages between its client and its server arrive in the order they were sent, in
 * every `bun test` process that loads Playwright.
 *
 * Our tests drive Playwright in the test's own process. Its client and its server then pass every
 * message to each other with `setImmediate`, one immediate a message (playwright-core's
 * inprocess.ts), and count on the immediates running in the order they were queued: a server's
 * `__create__` of an object has to reach the client before any later message that names it. In bun up
 * to 1.4.5 they don't always: `expect(promise).resolves` and `.rejects` wait by running the event loop
 * inside the matcher (https://github.com/oven-sh/bun/issues/45629, fixed on bun's main by
 * https://github.com/oven-sh/bun/pull/44833 and in no release yet), and a test that goes on in the
 * middle of a batch of immediates runs newer ones there before the rest of the batch. The client then
 * gets an event for an object it was never told of and throws outside any test, failing a run whose
 * every test passed: "Object with guid response@... was not bound in the connection" (CI run
 * 48915459480, attempt 3, desktop-window-sign-in.test.tsx) and "Cannot find object to
 * \"previewUpdated\"" (runs 48866454335, 48871449200, 48875327173 and 48889475918).
 *
 * So each side's queue is kept here: a message joins it when sent, and whichever of its immediates
 * runs takes the oldest message waiting. However the immediates are run, the messages go in order,
 * one an immediate, as before. scripts/browser-matchers.test.ts keeps `.resolves` and `.rejects` out
 * of browser code as well, so nothing else depends on the order a matcher runs things in.
 *
 * Loaded by every bunfig.toml's preload (tests/support/playwright-in-order-preload.ts), so every test
 * file's Playwright has it before its first message. It loads nothing where playwright-core is not
 * installed.
 */
import { createRequire } from "node:module";

/**
 * A message to `deliver`, in turn: each in a callback of its own from `schedule` (an immediate),
 * and whichever callback runs takes the oldest message waiting.
 */
export function inOrder<T>(
  deliver: (message: T) => unknown,
  schedule: (callback: () => void) => unknown = setImmediate,
): (message: T) => void {
  const waiting: T[] = [];
  const next = () => {
    deliver(waiting.shift() as T);
  };
  return (message) => {
    waiting.push(message);
    schedule(next);
  };
}

/** Marks a connection whose messages this keeps in order. */
export const IN_ORDER = Symbol.for("openbot.playwright-in-order");

type Side = {
  onmessage: (message: unknown) => void;
  dispatch: (message: unknown) => unknown;
  [IN_ORDER]?: true;
};
type InProcess = Side & { toImpl?: (object: unknown) => unknown };

/** Playwright's in-process client and server, from the `playwright-core` module object. */
export function connectionOf(playwright: unknown): {
  client: InProcess;
  server: Side;
} {
  const client = (playwright as { chromium?: { _connection?: InProcess } })
    .chromium?._connection;
  const server = client?.toImpl?.(client) as Side | undefined;
  if (
    !client ||
    !server ||
    typeof client.dispatch !== "function" ||
    typeof server.dispatch !== "function"
  )
    throw new Error(
      "playwright-core's in-process connection is not where tests/support/playwright-in-order.ts looks for it (inprocess.ts: chromium._connection, its toImpl). Find it again after the upgrade.",
    );
  return { client, server };
}

/** Keep the messages of `playwright` (the `playwright-core` module object) in order. */
export function keepInOrder(playwright: unknown): void {
  const { client, server } = connectionOf(playwright);
  if (client[IN_ORDER]) return;
  client.onmessage = inOrder((message) => server.dispatch(message));
  server.onmessage = inOrder((message) => client.dispatch(message));
  client[IN_ORDER] = true;
}

/** In a process that can load playwright-core, keep its messages in order. Whether it did. */
export async function keepPlaywrightInOrder(): Promise<boolean> {
  try {
    createRequire(import.meta.url).resolve("playwright-core");
  } catch (error) {
    if ((error as { code?: string }).code === "MODULE_NOT_FOUND") return false;
    throw error;
  }
  keepInOrder(await import("playwright-core"));
  return true;
}
