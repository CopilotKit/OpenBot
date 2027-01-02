import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ADDED, BOTH_DESIGNS } from "@openbot/tokens/redesign";

setDefaultTimeout(15_000);

/*
 * A part drawn in the new design's look with the switch off too (a rule written
 * `:is(:root[data-redesign], <part>)`) reads each added token at a value someone chose for the
 * switch off. With the switch off an added token is the scheme's stand-in, so when the Usage page's
 * day bars moved from the design's violet written out to `--day-column`, the Bot's usage card in
 * today's design lost its violet for the plain primary colour: nothing read a both-designs rule's
 * tokens, and the card's browser test compared layout only.
 *
 * So every added token such a part reads is listed for it in tokens/src/redesign.ts's BOTH_DESIGNS:
 * `keeps` (the design's value, written on the part by `bun run tokens:generate`) or `scheme` (the
 * stand-in, on purpose). A new part drawn in both designs is listed there too.
 */

const SRC = new URL("../src/", import.meta.url).pathname;
const GENERATED = new Set(["redesign.css"]);

/** Each part a rule draws in both designs, with the added tokens the rule reads. */
export function bothDesignsReads(css: string): Map<string, Set<string>> {
  const reads = new Map<string, Set<string>>();
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selector = "", body = ""] of text.matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  )) {
    const tokens = [...body.matchAll(/var\(\s*--([\w-]+)/g)]
      .map(([, name]) => name ?? "")
      .filter((name) => name in ADDED);
    for (const [, group = ""] of selector.matchAll(/:is\(([^()]*)\)/g)) {
      const alternatives = group.split(",").map((part) => part.trim());
      if (!alternatives.some((part) => /\[data-redesign\]/.test(part)))
        continue;
      for (const part of alternatives) {
        if (/\[data-redesign\]/.test(part)) continue;
        const seen = reads.get(part) ?? new Set<string>();
        for (const token of tokens) seen.add(token);
        reads.set(part, seen);
      }
    }
  }
  return reads;
}

function stylesheets(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [relative(SRC, path)] : [];
  });
}

const found = new Map<string, Set<string>>();
for (const file of stylesheets()) {
  if (GENERATED.has(file)) continue;
  for (const [part, tokens] of bothDesignsReads(
    readFileSync(join(SRC, file), "utf8"),
  )) {
    const seen = found.get(part) ?? new Set<string>();
    for (const token of tokens) seen.add(token);
    found.set(part, seen);
  }
}

describe("a part drawn in both designs reads each added token at a chosen value", () => {
  test("the rule finds a both-designs part and the added tokens it reads", () => {
    const reads = bothDesignsReads(`
      :is(:root[data-redesign], [data-card]) .bar { background: linear-gradient(var(--day-column), var(--foreground)); }
      :is(:root[data-redesign], [data-card]) .fill { background: var(--page-pale); }
      :root[data-redesign] .only-new { color: var(--page-accent); }
      :is(.a, .b) .other { color: var(--soft); }
      /* :is(:root[data-redesign], [data-note]) { color: var(--soft); } */
    `);
    expect(
      Object.fromEntries([...reads].map(([part, set]) => [part, [...set]])),
    ).toEqual({ "[data-card]": ["day-column", "page-pale"] });
  });

  test("every such part is listed, and every added token it reads is kept or left to the scheme", () => {
    const unlisted = [...found].flatMap(([part, tokens]) => {
      const listed = BOTH_DESIGNS[part];
      if (!listed) return [`${part}: not in BOTH_DESIGNS`];
      return [...tokens]
        .filter(
          (token) =>
            !listed.keeps.includes(token) && !listed.scheme.includes(token),
        )
        .map((token) => `${part}: --${token} is neither kept nor the scheme's`);
    });
    expect(unlisted).toEqual([]);
  });

  test("nothing is listed that no part reads", () => {
    const stale = Object.entries(BOTH_DESIGNS).flatMap(([part, listed]) =>
      [...listed.keeps, ...listed.scheme]
        .filter((token) => !found.get(part)?.has(token))
        .map((token) => `${part}: --${token}`),
    );
    expect(stale).toEqual([]);
  });

  test("with the switch off, a kept token is the design's value on its part", () => {
    const css = readFileSync(join(SRC, "redesign.css"), "utf8");
    const missing = Object.entries(BOTH_DESIGNS).flatMap(
      ([part, { keeps }]) => {
        const block = css.match(
          new RegExp(
            `:root:not\\(\\[data-redesign\\]\\) ${part.replace(/[[\]]/g, "\\$&")} \\{([^}]*)\\}`,
          ),
        )?.[1];
        return keeps
          .filter(
            (token) => !block?.includes(`--${token}: ${ADDED[token]?.light};`),
          )
          .map((token) => `${part}: --${token}`);
      },
    );
    expect(missing).toEqual([]);
  });
});
