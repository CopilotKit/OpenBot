import { expect, test } from "bun:test";
import {
  keptVerdictText,
  RECHECK_EVERY_MS,
  readKeptVerdict,
  recheckDue,
} from "../src/kept-checks";

test("coming back to the front checks again only once the last check is 15 minutes old", () => {
  const at = 1_000_000;
  expect(recheckDue(0, at)).toBe(true);
  expect(recheckDue(at, at + 60_000)).toBe(false);
  expect(recheckDue(at, at + RECHECK_EVERY_MS - 1)).toBe(false);
  expect(recheckDue(at, at + RECHECK_EVERY_MS)).toBe(true);
  // A clock set back never leaves the check waiting.
  expect(recheckDue(at, at - 1)).toBe(true);
});

test("the kept answer opens the app only for the build that kept it", () => {
  const ok = keptVerdictText({ kind: "ok" }, "1.2.8");
  expect(readKeptVerdict(ok, "1.2.8")).toEqual({ kind: "ok" });
  expect(readKeptVerdict(ok, "1.2.9")).toBeUndefined();
  expect(readKeptVerdict(ok, undefined)).toBeUndefined();
  const update = keptVerdictText(
    { kind: "app", detail: "Update OpenBot Mobile.", security: true },
    undefined,
  );
  expect(readKeptVerdict(update, undefined)).toEqual({
    kind: "app",
    detail: "Update OpenBot Mobile.",
    security: true,
  });
});

test("nothing kept, or something unreadable, is no answer", () => {
  expect(readKeptVerdict(null, "1.2.8")).toBeUndefined();
  expect(readKeptVerdict("not json", "1.2.8")).toBeUndefined();
  expect(
    readKeptVerdict(
      JSON.stringify({ release: "1.2.8", verdict: { kind: "app" } }),
      "1.2.8",
    ),
  ).toBeUndefined();
});
