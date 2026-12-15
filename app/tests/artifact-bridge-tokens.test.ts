import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOKENS } from "../../tokens/src/scheme";
import { safeTokenValue, THEME_TOKENS } from "@/lib/artifacts/bridge";

/**
 * What OpenBot's theme passes into an artifact's page, and what a page lets through.
 *
 * The bridge names every color the scheme has and the radius, so an artifact follows all of
 * OpenBot's look, a token added later included. And every value the scheme writes passes the page's
 * check, light and dark, while a value that could load something or break out of the declaration
 * does not.
 */

test("the theme a page is sent names every color in the scheme, and the radius", () => {
  expect([...THEME_TOKENS].sort() as string[]).toEqual(
    [...TOKENS, "radius"].sort(),
  );
});

test("every value the scheme writes passes the page's check, light and dark", () => {
  const css = readFileSync(
    join(import.meta.dir, "..", "src", "lib", "artifacts", "tokens.css"),
    "utf8",
  );
  const values = [...css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(
    ([, name, value]) => ({ name, value: value?.trim() ?? "" }),
  );
  expect(values.length).toBeGreaterThan(THEME_TOKENS.length);
  for (const { name, value } of values)
    if ((THEME_TOKENS as readonly string[]).includes(name ?? ""))
      expect({ name, safe: safeTokenValue(value) }).toEqual({
        name,
        safe: true,
      });
});

test("a value that could load something or end the declaration never passes", () => {
  for (const hostile of [
    'url("https://attacker.example/x.png")',
    "url(https://attacker.example/)",
    "oklch(0.5 0.1 200); background: red",
    "var(--secret)",
    "image-set(url(x) 1x)",
    "oklch(0.5 0.1 200) /* */",
    "#fff;",
    "expression(alert(1))",
    "rgb(0 0 0) url(x)",
    "",
    "red",
    "1px\\;",
    `rgb(${"1 ".repeat(60)})`,
  ])
    expect({ hostile, safe: safeTokenValue(hostile) }).toEqual({
      hostile,
      safe: false,
    });
});
