import { expect, test } from "bun:test";
import { expectSettled } from "./settled-read";

/*
 * expectSettled reads again until bun's own matcher holds, and the misses before it hold fail
 * nothing: a dialog still leaving counts 1, then 0.
 */

test("a read that is still changing is read again until the matcher holds", async () => {
  const counts = [1, 1, 0];
  let reads = 0;
  await expectSettled(async () => counts[Math.min(reads++, 2)]).toBe(0);
  expect(reads).toBe(3);
});

test("not, and any of bun's matchers, read again the same way", async () => {
  const words = ["", "Connecting…", "Connected with your key"];
  let reads = 0;
  await expectSettled(() => words[Math.min(reads++, 2)]).toContain("Connected");
  reads = 0;
  await expectSettled(() => words[Math.min(reads++, 2)]).not.toBe("");
  expect(reads).toBe(2);
});

test("a value that holds at once is read once", async () => {
  let reads = 0;
  await expectSettled(() => {
    reads++;
    return { showAll: true };
  }).toMatchObject({ showAll: true });
  expect(reads).toBe(1);
});

test("a read that fails says why, after what never held", async () => {
  let reads = 0;
  const error = await expectSettled(() => {
    if (reads++ < 2) return 1;
    throw new Error("Target page, context or browser has been closed");
  })
    .toBe(0)
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(String((error as Error).message)).toContain("toBe");
  expect(String(((error as Error).cause as Error).message)).toContain(
    "has been closed",
  );
});

test("a matcher bun does not have is a mistake, not a pass", async () => {
  const error = await (
    expectSettled(() => 1) as unknown as Record<string, () => Promise<void>>
  )
    .toBeSomethingElse?.()
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(TypeError);
});
