import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectionOf, IN_ORDER, inOrder } from "./playwright-in-order";

const ROOT = join(import.meta.dir, "..", "..");

/** The messages `post`ed, in the order `deliver` got them, with each callback run as `run` orders them. */
function delivered(
  sent: string[],
  run: (callbacks: (() => void)[]) => (() => void)[],
): string[] {
  const got: string[] = [];
  const callbacks: (() => void)[] = [];
  const post = inOrder<string>(
    (message) => got.push(message),
    (callback) => callbacks.push(callback),
  );
  for (const message of sent) post(message);
  for (const callback of run(callbacks)) callback();
  return got;
}

describe("Playwright's in-process messages", () => {
  test("arrive in the order sent, however their callbacks are run", () => {
    // What bun's `.resolves` did (playwright-in-order.ts): a newer callback run before older ones.
    const sent = ["__create__ response@1", "requestFinished response@1", "x"];
    expect(delivered(sent, (callbacks) => callbacks)).toEqual(sent);
    expect(delivered(sent, (callbacks) => [...callbacks].reverse())).toEqual(
      sent,
    );
    expect(delivered(sent, ([a, b, c]) => [c, a, b] as (() => void)[])).toEqual(
      sent,
    );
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
