import { isOwnAddress } from "@/lib/web-resources";

/**
 * The CSS filter as it was before it read CSS token by token, unchanged. It is the floor: whatever it
 * would take out, the filter of today takes out too (`leftToRemove`, web-resources.test.tsx and
 * diagram-styles-browser.test.tsx). A test's yardstick, never what the app runs.
 */

/** A CSS escape: up to six hex digits and one space after them, or any other one character. */
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([^\n\r\f0-9a-f]))/gi;

/**
 * CSS with its escapes written out, so `\75 rl(` is read as the `url(` the browser reads.
 */
export function unescapeCss(css: string): string {
  if (!css.includes("\\")) return css;
  return css.replace(CSS_ESCAPE, (_, hex: string | undefined, other) => {
    if (hex === undefined) return other as string;
    const code = Number.parseInt(hex, 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
      ? "�"
      : String.fromCodePoint(code);
  });
}

/** Functions that name a picture to load by a string inside them. */
const IMAGE_FUNCTIONS = new Set([
  "image-set",
  "-webkit-image-set",
  "image",
  "cross-fade",
  "-webkit-cross-fade",
  "src",
]);

/** The index just past the `)` that closes the function whose `(` is at `open`, or -1. */
function closing(css: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < css.length; index += 1) {
    const char = css[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/** The address a `url(…)` names, its quotes and spaces taken off. */
function urlTarget(inside: string): string {
  const trimmed = inside.trim();
  const quoted = /^(['"])([\s\S]*)\1$/.exec(trimmed);
  return (quoted ? quoted[2] : trimmed) ?? "";
}

/**
 * CSS with nothing in it that loads from another host: `@import` is taken out, and a `url()` or an
 * `image-set()` (and the other functions that name a picture) that names another host becomes
 * `none`. A reference inside the same document (`url(#gradient)`) and an address of this OpenBot's
 * own stay. Read with its escapes written out, as the browser reads it.
 */
export function cssWithoutOutsideLoads(
  input: string,
  own: (address: string) => boolean = (address) => isOwnAddress(address),
): string {
  const css = unescapeCss(input).replace(/@import\b[^;]*;?/gi, "");
  let out = "";
  let at = 0;
  const name = /(-?[a-z][a-z0-9-]*)\(/gi;
  for (;;) {
    name.lastIndex = at;
    const match = name.exec(css);
    if (!match) break;
    const fn = (match[1] ?? "").toLowerCase();
    const open = match.index + match[0].length - 1;
    if (fn !== "url" && !IMAGE_FUNCTIONS.has(fn)) {
      // Not one that loads: read on inside it, for a `url()` nested in a `var()` fallback and the like.
      out += css.slice(at, open + 1);
      at = open + 1;
      continue;
    }
    const end = closing(css, open);
    const whole =
      end === -1 ? css.slice(match.index) : css.slice(match.index, end);
    const inside = whole.slice(match[0].length, end === -1 ? undefined : -1);
    let keep: boolean;
    if (fn === "url") {
      const target = urlTarget(inside);
      keep = target.startsWith("#") || (target !== "" && own(target));
    } else {
      // Every string and every `url()` inside must be a reference or our own.
      const strings = [
        ...inside.matchAll(/(['"])((?:\\.|(?!\1)[\s\S])*)\1/g),
      ].map((found) => found[2] ?? "");
      keep =
        cssWithoutOutsideLoads(inside, own) === inside &&
        strings.every((value) => value.startsWith("#") || own(value));
    }
    out += css.slice(at, match.index) + (keep ? whole : "none");
    at = end === -1 ? css.length : end;
  }
  return out + css.slice(at);
}

/** Whether the filter of before finds something to take out of CSS the filter of today wrote. */
export function leftToRemove(
  css: string,
  own?: (address: string) => boolean,
): boolean {
  return cssWithoutOutsideLoads(css, own) !== unescapeCss(css);
}
