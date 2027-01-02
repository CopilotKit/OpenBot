/**
 * How long one real-browser test may take by default, in every job that runs the browser tests
 * (ci.yml's `app (real browser)`, its Chromium and WebKit shards and the desktop setup window, and
 * `tests (changed files)` through scripts/ci-run-tests.ts): 15 s, as
 * the unit tests have (package.json's `test` script). A test that sets its own time keeps it.
 *
 * Measured on CI's merge group runs 48680868950, 48682911763 and 48682914581 (10 December): the
 * passing browser tests' p95 was 8.1 s (the Chromium list), 10.5 s (Chromium shards) and 11.1 s
 * (WebKit shards), and 4.2 s in the desktop window's; 248 of 1,827 tests in the Chromium list ran
 * past 5 s, every one with a time of its own. At 5 s a test that holds no time of its own failed
 * when its runner was loaded: nine in `app (real browser)` on run 48683829562, seven more passing
 * only on their retry. 15 s is above every p95 with room for a loaded runner, and what a fork's
 * runner already had (TEST_TIMEOUT_MS). scripts/browser-test-timeout.test.ts holds every browser run
 * to it.
 */
export const BROWSER_TEST_TIMEOUT_MS = 15_000;
