import { expect, test } from "bun:test";
import { formatValue } from "./format";

test("a malformed date stays as written instead of rolling into another month", () => {
  expect(formatValue("2026-02-29", { format: "date", locale: "en-US" })).toBe(
    "2026-02-29",
  );
  expect(formatValue("2024-02-29", { format: "date", locale: "en-US" })).toBe(
    "Feb 29, 2024",
  );
});

test("calendar years below 100 retain their actual year", () => {
  const options = { format: "date", locale: "en-US" } as const;
  expect(formatValue("0042-11-20", options)).toBe("Nov 20, 42");
});

test("an invalid locale cannot break rendering or export of a date", () => {
  const options = { format: "date", locale: "en_US" } as const;
  expect(formatValue("2026-11-20", options)).toBe("2026-11-20");
});
