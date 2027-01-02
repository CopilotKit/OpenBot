import { afterEach, beforeEach } from "bun:test";
import * as React from "react";

/**
 * NO TEST LETS REACT DROP WORK THAT SUSPENDED INSIDE `act`.
 *
 * Under `act` (which `render`, `fireEvent` and every Testing Library query's wrapper use), React
 * puts the work it schedules on an act queue and runs it when the act scope closes. A render that
 * suspends there on a promise (a panel view still loading, `lazy`, `use`) is left on that queue,
 * and when the scope closes the queue is thrown away, while the root still believes that task is
 * scheduled. When the promise resolves, React sees a task already scheduled at that priority and
 * schedules nothing: the suspended part of the page stays empty until some unrelated update at
 * another priority happens to wake the root. Nothing in a browser works that way; only a test can
 * do it, and it makes that test pass or fail on how fast the promise resolved.
 *
 * Found on the computer panel (computer-redesign-control.test.tsx): the test pressed Open computer
 * while the panel's view was still loading (the frame warms every panel view when it draws,
 * lazy-view.ts), the press's act dropped the panel body's render, and `findByRole("button",
 * { name: "Take control" })` waited its full second for a body that was never going to draw. On a
 * busy machine only. React says so once per process ("A component suspended inside an `act` scope,
 * but the `act` call was not awaited"), and only in the console, where nobody reads it.
 *
 * So every act scope is watched here: when one closes, the queue it ran is checked after React has
 * flushed it, and a queue still holding work means React dropped it. The test that did it fails
 * after it runs, with the line of the test that opened the scope. React's own one-line warning is
 * failed the same way, in case its act queue ever changes shape. The fix is in the test: let what
 * can suspend finish loading before the act that draws it (for the side panel's views,
 * `panelViewsLoaded()` in ./panel-views.ts), or make the press an awaited async act
 * (`await act(async () => fireEvent.click(button))`), which keeps the render, and then wait for the
 * state with `findBy*` (testing-library.com/docs/dom-testing-library/api-async;
 * react.dev/reference/react/act: "We recommend using act with await and an async function").
 *
 * Not failed here: "An update to X inside a test was not wrapped in act(...)". That update goes to
 * React's own scheduler and is drawn; `findBy*` and `waitFor` wait for it. Only dropped work is lost.
 *
 * ./dropped-suspense.test.tsx plants the dropped pattern and the awaited one.
 */

/** The act queue as React keeps it: callbacks still to run, or null outside any act scope. */
type ActQueue = unknown[] | null;

/** React's shared internals: where `act` keeps its queue, and where react-dom reads it. */
const internals = (
  React as unknown as {
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
      actQueue?: ActQueue;
    };
  }
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

if (!internals || !("actQueue" in internals))
  throw new Error(
    "React no longer keeps its act queue where app/tests/dropped-suspense.ts watches it: find where this React version keeps it, or the guard against dropped suspended work watches nothing.",
  );

/** React's own warning for the same thing, printed once per process. */
const REACT_WARNING =
  "A component suspended inside an `act` scope, but the `act` call was not awaited";

/** The dropped work noted since the last test began: each the line of test code that opened its act scope. */
const dropped: string[] = [];

/** The first line of test code in a stack, else its first frame outside React and Testing Library. */
function testLine(stack: string | undefined): string {
  const frames = (stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim());
  const inTest = frames.find((line) => /\.(test|fixture)\.tsx?:/.test(line));
  const outside = frames.find(
    (line) =>
      !/node_modules|dropped-suspense\.ts|react-teardown|settle-react-work/.test(
        line,
      ),
  );
  return (inTest ?? outside ?? "an unknown place").replace(/^at /, "");
}

let queue: ActQueue = internals.actQueue ?? null;
/** Where the outermost act scope now open was opened. */
let openedAt: string | undefined;

Object.defineProperty(internals, "actQueue", {
  configurable: true,
  enumerable: true,
  get: () => queue,
  set(next: ActQueue) {
    const closing = next === null && queue !== null ? queue : null;
    // A new outermost scope: note where it was opened, for the failure's message.
    if (next !== null && queue === null) openedAt = new Error().stack;
    queue = next;
    if (!closing) return;
    const where = openedAt;
    // React flushes the closing queue right after it lets go of it, in the same turn; a microtask
    // later, whatever is still on it was dropped.
    queueMicrotask(() => {
      if (closing.length > 0) dropped.push(testLine(where));
    });
  },
});

const consoleError = console.error;
console.error = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].startsWith(REACT_WARNING))
    dropped.push(`React's warning: ${REACT_WARNING}`);
  consoleError(...args);
};

/** The dropped work noted since the last call, forgotten. For this guard's own test. */
export function takeDroppedSuspense(): string[] {
  return dropped.splice(0);
}

beforeEach(() => {
  dropped.length = 0;
});

afterEach(() => {
  const lost = takeDroppedSuspense();
  if (lost.length === 0) return;
  throw new Error(
    `React dropped work that suspended inside act, so what it was drawing may never appear (app/tests/dropped-suspense.ts). Let what suspends load before the act that draws it (the side panel's views: await panelViewsLoaded() from app/tests/panel-views.ts), or make the press an awaited async act (await act(async () => fireEvent.click(button))), then wait with findBy*. Opened at: ${[...new Set(lost)].join("; ")}`,
  );
});
