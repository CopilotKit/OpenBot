import { beforeEach } from "bun:test";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { atTestEnd } from "../../tests/support/wait-until";

/**
 * A TESTING LIBRARY WAIT ENDS WITH ITS TEST. bun cannot stop a test's function once its time is up
 * (bun 1.4): the function carries on, so a `waitFor` or a `findBy…` it was in gave up during the
 * test's retry and failed that, and the retry's own gave up between later tests, as "Unhandled error
 * between tests". A test cut off once on a loaded runner then failed its shard, retry and all
 * (app/tests/computer-activity-conversation.test.tsx, twice on 2 January 2027).
 *
 * So once its test is over such a wait never settles, as `waitUntil`'s does not
 * (tests/support/wait-until.ts), and the rest of that go's function never runs. That holds for a
 * wait that finds what it looked for, too: what it found is the retry's page.
 *
 * Every async call of Testing Library's, user-event's included, goes through its `asyncWrapper`,
 * which `@testing-library/react` sets when a test file loads it. This goes around that one, before
 * each test, for each copy of Testing Library loaded by then. What it can't reach is a wait of a
 * test's own making (a bare `setTimeout`), and a test in a `describe.concurrent` block, where bun
 * tells nothing that its test is over.
 */

type AsyncWrapper = <T>(callback: () => Promise<T>) => Promise<T>;
type TestingLibrary = {
  configure(config: { asyncWrapper: AsyncWrapper }): void;
  getConfig(): { asyncWrapper: AsyncWrapper };
};

const require = createRequire(import.meta.url);
const ours = new WeakSet<AsyncWrapper>();

/** `@testing-library/dom`'s own module for each project, by path: read only once a file loaded it. */
const paths = new Set<string>();
for (const project of ["..", "../../desktop"]) {
  const resolve = (specifier: string, from: string) =>
    realpathSync(Bun.resolveSync(specifier, from));
  try {
    const react = resolve(
      "@testing-library/react",
      join(import.meta.dir, project),
    );
    paths.add(resolve("@testing-library/dom", dirname(react)));
  } catch (error) {
    // The desktop app installs its own dependencies, and without them none of its DOM tests run.
    if (project === "..") throw error;
  }
}

function endingWithTheTest(wrapped: AsyncWrapper): AsyncWrapper {
  const wrapper: AsyncWrapper = async (callback) => {
    let over = false;
    try {
      atTestEnd(() => {
        over = true;
      });
    } catch {
      // Outside a test, or in a concurrent one: nothing says when it is over.
    }
    try {
      const found = await wrapped(callback);
      return over ? await never() : found;
    } catch (error) {
      if (over) return never();
      throw error;
    }
  };
  ours.add(wrapper);
  return wrapper;
}

const never = () => new Promise<never>(() => {});

beforeEach(() => {
  for (const path of paths) {
    const library = require.cache[path]?.exports as TestingLibrary | undefined;
    if (!library) continue;
    const { asyncWrapper } = library.getConfig();
    if (!ours.has(asyncWrapper))
      library.configure({ asyncWrapper: endingWithTheTest(asyncWrapper) });
  }
});
