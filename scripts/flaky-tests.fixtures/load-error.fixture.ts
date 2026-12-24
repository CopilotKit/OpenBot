import { test } from "bun:test";

/** Run by scripts/flaky-tests.test.ts, never by the suite: a file that fails while it loads. */
throw new Error("this file fails while it loads");

// biome-ignore lint/correctness/noUnreachable: the point of the fixture
test("never registered", () => {});
