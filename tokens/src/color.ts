/**
 * OKLCH to sRGB, for the apps that can't draw an `oklch()` color: React Native, and the desktop
 * app's native first paint. Björn Ottosson's OKLab matrices; a channel outside sRGB is clipped.
 */

export type Rgb = { r: number; g: number; b: number; alpha: number };

const OKLCH =
  /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)(%?))?\s*\)$/;

export function parseOklch(color: string) {
  const match = OKLCH.exec(color.trim());
  if (!match) throw new Error(`not an oklch() color: ${color}`);
  const [, l, c, h, alpha, percent] = match;
  return {
    l: Number(l),
    c: Number(c),
    h: Number(h),
    alpha: alpha === undefined ? 1 : Number(alpha) / (percent ? 100 : 1),
  };
}

/**
 * sRGB's transfer function, from a linear channel. The channel is clipped first: a color outside
 * sRGB has a channel below 0, and a negative number to a fractional power is NaN.
 */
function encode(linear: number) {
  const c = Math.min(1, Math.max(0, linear));
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(v * 255);
}

export function oklchToRgb(color: string): Rgb {
  const { l, c, h, alpha } = parseOklch(color);
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    r: encode(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
    g: encode(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
    b: encode(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
    alpha,
  };
}

const hex = (n: number) => n.toString(16).padStart(2, "0");

/** `#rrggbb`, or `#rrggbbaa` when the color is translucent. */
export function oklchToHex(color: string) {
  const { r, g, b, alpha } = oklchToRgb(color);
  const rgb = `#${hex(r)}${hex(g)}${hex(b)}`;
  return alpha === 1 ? rgb : `${rgb}${hex(Math.round(alpha * 255))}`;
}

/** `#rrggbb` or `#rrggbbaa`, back to channels of 0–255. */
export function hexToRgb(value: string): Rgb {
  const channel = (at: number) => Number.parseInt(value.slice(at, at + 2), 16);
  return {
    r: channel(1),
    g: channel(3),
    b: channel(5),
    alpha: value.length === 9 ? channel(7) / 255 : 1,
  };
}

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, a keyword the tokens use, or `oklch()`, as channels of 0–255. */
function plainColor(value: string): Rgb {
  const v = value.trim().toLowerCase();
  if (v === "white") return { r: 255, g: 255, b: 255, alpha: 1 };
  if (v === "black") return { r: 0, g: 0, b: 0, alpha: 1 };
  if (v === "transparent") return { r: 0, g: 0, b: 0, alpha: 0 };
  if (v.startsWith("oklch(")) return oklchToRgb(v);
  if (/^#[\da-f]{3}$/.test(v))
    return hexToRgb(`#${[...v.slice(1)].map((c) => c + c).join("")}`);
  if (/^#[\da-f]{6}([\da-f]{2})?$/.test(v)) return hexToRgb(v);
  throw new Error(`not a color the tokens use: ${value}`);
}

const MIX = /^color-mix\(\s*in srgb\s*,(.+)\)$/;

/**
 * A token's value as channels, for an app that can't draw CSS's own functions (React Native has no
 * `color-mix()` or `oklch()`). `color-mix(in srgb, …)` is mixed as CSS mixes it: premultiplied by
 * alpha, the second color taking what the first leaves when it gives no percentage. Channels stay
 * unrounded, so `toHex` rounds once.
 */
export function cssColorToRgb(value: string): Rgb {
  const mix = MIX.exec(value.trim());
  if (!mix) return plainColor(value);
  const parts = (mix[1] as string).split(",").map((part) => {
    const at = /\s([\d.]+)%\s*$/.exec(part);
    return {
      color: plainColor(at ? part.slice(0, at.index) : part),
      share: at ? Number(at[1]) / 100 : undefined,
    };
  });
  const [a, b] = parts as [(typeof parts)[0], (typeof parts)[0]];
  const p = a.share ?? (b.share === undefined ? 0.5 : 1 - b.share);
  const q = b.share ?? 1 - p;
  const alpha = a.color.alpha * p + b.color.alpha * q;
  const channel = (x: number, y: number) =>
    alpha === 0 ? 0 : (x * a.color.alpha * p + y * b.color.alpha * q) / alpha;
  return {
    r: channel(a.color.r, b.color.r),
    g: channel(a.color.g, b.color.g),
    b: channel(a.color.b, b.color.b),
    alpha,
  };
}

/** `#rrggbb`, or `#rrggbbaa` when the color is translucent. */
export function toHex({ r, g, b, alpha }: Rgb) {
  const rgb = `#${hex(Math.round(r))}${hex(Math.round(g))}${hex(Math.round(b))}`;
  return alpha >= 1 ? rgb : `${rgb}${hex(Math.round(alpha * 255))}`;
}

/*
 * WCAG 2's contrast, for the tests that hold the scheme and the skins to it
 * (tokens/tests/contrast.test.ts, app/tests/skins-opendots-a11y.test.ts). One copy, so the two
 * cannot measure differently.
 */

/** `top` laid over an opaque `under`, as the browser draws a translucent color. */
export function over(top: Rgb, under: Rgb): Rgb {
  const mix = (a: number, b: number) => a * top.alpha + b * (1 - top.alpha);
  return {
    r: mix(top.r, under.r),
    g: mix(top.g, under.g),
    b: mix(top.b, under.b),
    alpha: 1,
  };
}

/**
 * An opaque color back to OKLCH: its lightness, its chroma (how colorful it is) and its hue in
 * degrees. For the tests that ask what color a tint comes out as once the browser has laid it
 * over a surface (tokens/tests/status-fill.test.ts).
 */
export function rgbToOklch({ r, g, b }: Rgb) {
  const linear = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(bb, a) * 180) / Math.PI;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.hypot(a, bb),
    h: h < 0 ? h + 360 : h,
  };
}

/** How far apart two hues are, in degrees round the wheel: 0 to 180. */
export function hueDistance(a: number, b: number) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Relative luminance, from channels of 0–255. */
export function luminance({ r, g, b }: Rgb) {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** The contrast ratio of two opaque colors, 1 to 21. */
export function contrast(a: Rgb, b: Rgb) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
