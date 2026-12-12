/**
 * How long a test file's afterAll may take to close the browsers it launched: a minute, where a
 * hook's default is the run's test timeout (5 s in CI's browser jobs). Closing WebKit on a loaded
 * runner took longer than 5 s and failed a job whose every test had passed (CI run 48636293759,
 * move-to-cloud-settings.test.tsx). Bun takes a hook's own timeout as its second argument
 * (`afterAll(fn, ms)`, https://bun.com/reference/bun/test/afterAll); scripts/browser-teardown.test.ts
 * holds every afterAll that closes something in these tests to it.
 */
export const BROWSER_TEARDOWN_MS = 60_000;
