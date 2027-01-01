import { readFileSync } from "node:fs";
import { oklchToRgb, over, parseOklch, type Rgb } from "../../tokens/src/color";
import { type Mode, scheme, TOKENS, type Token } from "../../tokens/src/scheme";

/*
 * The colors a skin draws, worked out the way the browser draws them, for the tests that measure
 * them (skins.test.ts, skins-opendots-a11y.test.ts).
 *
 * A skin's color roles sit in the block light and dark share (`:root[data-skin="x"],
 * :root[data-skin="x"].dark`), and each reads the scheme: a token (`var(--muted)`), another of the
 * skin's roles, `transparent`, or a `color-mix()` of those, as a state is made from the tokens
 * there are (docs/design-system.md). Anything else is an error, so a role that stops reading the
 * scheme cannot be measured by accident.
 */

type Oklch = { l: number; c: number; h: number; alpha: number };

export function skinCss(id: string) {
  return readFileSync(
    new URL(`../src/skins/${id}/skin.css`, import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The declarations of the first rule whose selector is exactly `selector`. */
export function declarations(css: string, selector: string) {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No rule for ${selector}`);
  const body = css.slice(start + selector.length + 2, css.indexOf("}", start));
  const found: Record<string, string> = {};
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    found[match[1]] = match[2].replace(/\s+/g, " ").trim();
  }
  return found;
}

/**
 * Each of a skin's color roles and what it reads, in today's design: skin.css is gated off under
 * the new design (`:not([data-redesign])`), where the skin's variant.css sets its roles instead.
 */
export function skinRoles(id: string) {
  return declarations(
    skinCss(id),
    `:root[data-skin="${id}"]:not([data-redesign]),\n:root[data-skin="${id}"]:not([data-redesign]).dark`,
  );
}

const isToken = (name: string): name is Token =>
  (TOKENS as string[]).includes(name);

/** The top-level arguments of a function's parentheses, split on their commas. */
function args(inside: string) {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < inside.length; i++) {
    if (inside[i] === "(") depth++;
    if (inside[i] === ")") depth--;
    if (inside[i] === "," && depth === 0) {
      parts.push(inside.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(inside.slice(from).trim());
  return parts;
}

const TRANSPARENT: Oklch = { l: 0, c: 0, h: 0, alpha: 0 };

/**
 * CSS Color 4's `color-mix()`, in oklab or oklch: premultiplied by alpha, and in oklch along the
 * shorter way round the hue, a grey (no chroma) taking the other color's hue.
 */
function mix(space: string, a: Oklch, p: number, b: Oklch): Oklch {
  const q = 1 - p;
  const alpha = a.alpha * p + b.alpha * q;
  if (alpha === 0) return TRANSPARENT;
  const pre = (x: number, y: number) =>
    (x * a.alpha * p + y * b.alpha * q) / alpha;
  if (space === "oklab") {
    const ab = (color: Oklch) => [
      color.c * Math.cos((color.h * Math.PI) / 180),
      color.c * Math.sin((color.h * Math.PI) / 180),
    ];
    const [aa, ba] = ab(a);
    const [ab2, bb] = ab(b);
    const A = pre(aa as number, ab2 as number);
    const B = pre(ba as number, bb as number);
    return {
      l: pre(a.l, b.l),
      c: Math.hypot(A, B),
      h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360,
      alpha,
    };
  }
  if (space === "oklch") {
    const grey = (color: Oklch) => color.c < 1e-4 || color.alpha === 0;
    const ha = grey(a) ? b.h : a.h;
    const hb = grey(b) ? a.h : b.h;
    const turn = ((hb - ha + 540) % 360) - 180;
    return {
      l: pre(a.l, b.l),
      c: pre(a.c, b.c),
      h: (ha + turn * q + 360) % 360,
      alpha,
    };
  }
  throw new Error(`color-mix in ${space} is not measured`);
}

/** `color-mix(in space, a p%, b q%)`, its percentages as CSS fills them in. */
function colorMix(inside: string, read: (value: string) => Oklch) {
  const [method, first, second] = args(inside);
  const space = /^in (\w+)$/.exec(method ?? "")?.[1];
  if (!space || !first || !second)
    throw new Error(`Not a color-mix() this measures: ${inside}`);
  const part = (text: string) => {
    const match = /^(.*?)\s+([\d.]+)%$/.exec(text);
    return match
      ? { color: read(match[1] as string), share: Number(match[2]) / 100 }
      : { color: read(text), share: undefined };
  };
  const a = part(first);
  const b = part(second);
  const p = a.share ?? (b.share === undefined ? 0.5 : 1 - b.share);
  return mix(space, a.color, p, b.color);
}

/**
 * The color a value draws in `mode`: a token of the scheme, one of the skin's roles, or an
 * expression of them.
 */
export function skinColor(id: string, mode: Mode, value: string): Rgb {
  const roles = skinRoles(id);
  const read = (text: string, seen: string[] = []): Oklch => {
    const name = /^(?:var\()?--([\w-]+)\)?$/.exec(text.trim())?.[1];
    if (name !== undefined) {
      if (isToken(name)) return parseOklch(scheme[mode][name]);
      const role = roles[`--${name}`];
      if (role === undefined || seen.includes(name))
        throw new Error(`--${name} reads nothing the scheme measures`);
      return read(role, [...seen, name]);
    }
    if (text.trim() === "transparent") return TRANSPARENT;
    const inside = /^color-mix\((.*)\)$/.exec(text.trim())?.[1];
    if (inside !== undefined)
      return colorMix(inside, (part) => read(part, seen));
    throw new Error(`${text} reads no token of the scheme`);
  };
  const { l, c, h, alpha } = read(value);
  return oklchToRgb(
    `oklch(${l.toFixed(6)} ${c.toFixed(6)} ${h.toFixed(4)} / ${alpha.toFixed(6)})`,
  );
}

/** Colors laid one over the next, the first on top; the last is opaque. */
export function layered(colors: Rgb[]): Rgb {
  return colors.reduceRight((under, top) => over(top, under));
}
