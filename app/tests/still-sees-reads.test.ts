import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Guard: `still(page)` (./page-still.ts) can see every read a browser test's page makes.
 *
 * A browser test measures a screen once `still` says nothing on it moves and no read is on its way.
 * It sees the reads through the page's query client, at `window.__TANSTACK_QUERY_CLIENT__`. The app's
 * client is put there by query-client.ts; a fixture's own client by ./watched-query-client. A
 * fixture that made a plain `new QueryClient` drew from a client `still` couldn't see, and a screen
 * whose read was still out (or failing, and about to be retried) was measured as done. That is how
 * the app-access card's layout tests failed at random (issues #3740, #3742, #3745): measured, then
 * swapped for another card when its unanswered read failed a second later.
 */

const TESTS = import.meta.dir;

test("the app's query client is where still() looks for it", () => {
  const source = readFileSync(
    join(TESTS, "..", "src", "query-client.ts"),
    "utf8",
  );
  expect(source).toMatch(/\.__TANSTACK_QUERY_CLIENT__\s*=\s*queryClient/);
  expect(readFileSync(join(TESTS, "page-still.ts"), "utf8")).toContain(
    "__TANSTACK_QUERY_CLIENT__",
  );
});

describe("a browser fixture's own query client is watched", () => {
  const fixtures = readdirSync(TESTS).filter((file) =>
    /\.fixture\.tsx?$/.test(file),
  );

  test("there are fixtures to read", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  test("none makes a plain QueryClient", () => {
    expect(
      fixtures.filter((file) =>
        /\bnew\s+QueryClient\s*\(/.test(
          readFileSync(join(TESTS, file), "utf8"),
        ),
      ),
    ).toEqual([]);
  });
});
