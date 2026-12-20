import type {
  ThemeColors,
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import { type Mode, type Palette, scheme } from "@openbot/tokens/scheme";
import {
  ColorSpace,
  contrastWCAG21,
  HSL,
  HWB,
  Lab,
  LCH,
  OKLab,
  OKLCH,
  type PlainColorObject,
  parse,
  serialize,
  sRGB,
  sRGB_Linear,
  to,
  toGamut,
  XYZ_D50,
  XYZ_D65,
} from "colorjs.io/fn";

/**
 * A person's theme, resolved into the custom properties an artifact draws with, readable in light
 * and in dark.
 *
 * THE PERSON'S COLOURS ARE KEPT EXACTLY. Every colour the theme names is set as it is.
 *
 * THE THEME'S SURFACES DECIDE THE SCHEME. A theme that sets a surface (its background, else its
 * cards) is drawn on that surface in both modes: a cream deck stays cream in dark mode. Whatever the
 * theme leaves out is filled from OpenBot's own light scheme when that surface is light, and its dark
 * scheme when it is dark, so a cream deck in dark mode gets OpenBot's light cards, borders and text,
 * not the dark ones meant for a dark page. A theme with no surface but a text colour takes the
 * scheme that text is readable on; a theme with neither follows the app's mode. The theme's own
 * `dark` layer is laid over `colors` in dark mode first, and wins.
 *
 * TEXT IS ALWAYS DERIVED READABLE. Every text colour the theme doesn't name (body text, quiet text,
 * text on cards, on the brand colour, on the accent, and the good, warning and bad colours drawn as
 * text) is checked against the surfaces it sits on and, when it falls short of WCAG 2.1 AA (4.5:1),
 * moved in lightness, keeping its hue, until it meets it. Chart colours the theme doesn't name are
 * held to 3:1 against the cards they are drawn on. A colour the person chose is never moved, even
 * when it falls short: it is theirs.
 *
 * Colours are read with Color.js (colorjs.io), so a theme may use any colour CSS takes: hex, rgb(),
 * hsl(), hwb(), lab(), lch(), oklab(), oklch().
 */

for (const space of [
  XYZ_D65,
  XYZ_D50,
  sRGB_Linear,
  sRGB,
  HSL,
  HWB,
  Lab,
  LCH,
  OKLab,
  OKLCH,
]) {
  ColorSpace.register(space);
}

/** WCAG 2.1 AA for body text, and for large text, figures and the parts of a chart. */
export const TEXT_CONTRAST = 4.5;
export const GRAPHIC_CONTRAST = 3;

type ColorKey = Exclude<keyof ThemeColors, "chart">;

/** Which of the scheme's custom properties each theme colour sets. */
export const THEME_TOKENS: Record<ColorKey, string[]> = {
  primary: ["--primary", "--ring", "--sidebar-primary"],
  primaryForeground: ["--primary-foreground", "--sidebar-primary-foreground"],
  background: ["--background"],
  foreground: ["--foreground"],
  card: ["--card", "--popover"],
  cardForeground: ["--card-foreground", "--popover-foreground"],
  muted: ["--muted", "--secondary"],
  mutedForeground: ["--muted-foreground"],
  accent: ["--accent"],
  accentForeground: ["--accent-foreground"],
  border: ["--border", "--input"],
  success: ["--success"],
  warning: ["--warning"],
  destructive: ["--destructive"],
};

const CHART_TOKENS = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
] as const;

/** A colour Color.js can read, or nothing. A theme colour is validated, so this is a guard. */
function read(colour: string): PlainColorObject | undefined {
  try {
    return to(parse(colour), "srgb");
  } catch {
    return undefined;
  }
}

/** `colour` laid over `ground`, as the eye sees a translucent colour: one opaque sRGB colour. */
function flatten(
  colour: PlainColorObject,
  ground: PlainColorObject,
): PlainColorObject {
  const alpha = colour.alpha ?? 1;
  if (alpha >= 1) return colour;
  const [r, g, b] = colour.coords.map(
    (part, index) =>
      (part ?? 0) * alpha + (ground.coords[index] ?? 0) * (1 - alpha),
  );
  return { space: colour.space, coords: [r ?? 0, g ?? 0, b ?? 0], alpha: 1 };
}

const WHITE = read("#ffffff") as PlainColorObject;
const BLACK = read("#000000") as PlainColorObject;

/** The WCAG 2.1 contrast ratio of two CSS colours, the first laid over the second. */
export function contrastRatio(foreground: string, background: string): number {
  const back = read(background);
  const fore = read(foreground);
  if (!back || !fore) return 1;
  const ground = flatten(back, WHITE);
  return contrastWCAG21(flatten(fore, ground), ground);
}

function lowestContrast(
  colour: PlainColorObject,
  surfaces: PlainColorObject[],
) {
  return Math.min(
    ...surfaces.map((surface) =>
      contrastWCAG21(flatten(colour, surface), surface),
    ),
  );
}

/** Whether text reads better dark on this colour than light on it. */
function isLight(colour: PlainColorObject): boolean {
  return contrastWCAG21(colour, BLACK) >= contrastWCAG21(colour, WHITE);
}

function hex(colour: PlainColorObject): string {
  return serialize(to(toGamut(colour, { space: "srgb" }), "srgb"), {
    format: "hex",
  });
}

/**
 * `candidate`, or the nearest colour of its hue that reads at `target` on every one of `surfaces`:
 * its lightness moved toward black or white, whichever side has the room. When neither end of its
 * hue reaches the target (a mid-grey surface), black or white, whichever reads better.
 */
export function readableOn(
  candidate: string,
  surfaces: string[],
  target: number,
  /**
   * The colour is also drawn on a tint of itself over those surfaces (a badge: `bg-success/10`
   * under `text-success`), this strong.
   */
  tint = 0,
): string {
  const grounds = surfaces
    .map(read)
    .filter((colour): colour is PlainColorObject => !!colour)
    .map((colour) => flatten(colour, WHITE));
  const start = read(candidate);
  if (!start || grounds.length === 0) return candidate;
  const contrast = (colour: PlainColorObject) =>
    lowestContrast(colour, [
      ...grounds,
      ...(tint > 0
        ? grounds.map((ground) => flatten({ ...colour, alpha: tint }, ground))
        : []),
    ]);
  const opaque = flatten(start, grounds[0] as PlainColorObject);
  if (contrast(opaque) >= target) return candidate;
  // A little past the line, so rounding to hex, and the browser mixing a tint its own way, never
  // lands a derived colour just under it.
  const aim = target + 0.1;
  const darker = contrast(BLACK) >= contrast(WHITE);
  const end = darker ? BLACK : WHITE;
  if (contrast(end) < aim) return hex(end);
  const [l = 0, c = 0, h = 0] = to(opaque, "oklch").coords.map(
    (part) => part ?? 0,
  );
  const at = (lightness: number) =>
    to(
      toGamut(
        { space: OKLCH, coords: [lightness, c, h], alpha: 1 },
        {
          space: "srgb",
        },
      ),
      "srgb",
    );
  // The least change that reads: between where it is (too faint) and the end (reads).
  let near = l;
  let far = darker ? 0 : 1;
  for (let step = 0; step < 24; step += 1) {
    const middle = (near + far) / 2;
    if (contrast(at(middle)) >= aim) far = middle;
    else near = middle;
  }
  return hex(at(far));
}

/** The colours in force for this mode: `colors`, with the `dark` layer over it in dark mode. */
function colorsFor(theme: ThemeOverride, mode: Mode): ThemeColors {
  if (mode === "light" || !theme.dark) return { ...theme.colors };
  return { ...theme.colors, ...theme.dark };
}

/** The OpenBot scheme that fills what the theme leaves out: the one its surface belongs to. */
export function fillScheme(theme: ThemeOverride | undefined, mode: Mode): Mode {
  if (!theme) return mode;
  const colors = colorsFor(theme, mode);
  const surface = colors.background ?? colors.card;
  if (surface) {
    const colour = read(surface);
    if (colour) return isLight(flatten(colour, WHITE)) ? "light" : "dark";
  }
  if (colors.foreground) {
    const colour = read(colors.foreground);
    if (colour) return isLight(flatten(colour, WHITE)) ? "dark" : "light";
  }
  return mode;
}

type Derived = {
  /** The custom properties it sets. */
  tokens: string[];
  /** The theme colour that sets it, which is never moved. */
  own?: ColorKey;
  /** Where to start from: a colour the person chose for something like it, else OpenBot's. */
  from: (colors: ThemeColors, base: Palette) => string;
  /** The surfaces it is drawn on. */
  on: ColorKey[];
  target: number;
  /** Also drawn on a tint of itself this strong (the good, warning and bad badges). */
  tint?: number;
};

/**
 * Of the scheme's text colours, the first that reads on a fill, else the one that reads best.
 *
 * TEXT ON A BRAND FILL STARTS FROM THE SCHEME'S TEXT THAT READS ON IT (16 Dec 2026). The text on a
 * theme's primary started from OpenBot's own `primary-foreground`, which in the dark scheme is ink
 * (OpenBot's dark primary is light). On a deck whose dark layer kept a dark navy primary (GPT-6.2
 * Sol's finance review, live, by hand), that ink was moved toward white only until it passed 4.5:1,
 * and its section slides drew their titles in a dull mid grey. Text on a filled colour is the
 * scheme's light or dark text, whichever reads on it, as shadcn's own pairs are; the move to 4.5:1
 * stays for when neither does.
 */
function clearestOn(fill: string, candidates: string[]): string {
  const reads = candidates.find(
    (candidate) => contrastRatio(candidate, fill) >= TEXT_CONTRAST,
  );
  if (reads) return reads;
  return candidates.reduce((best, candidate) =>
    contrastRatio(candidate, fill) > contrastRatio(best, fill)
      ? candidate
      : best,
  );
}

/** `bg-success/10` and the like, under the state's own text. */
const STATE_TINT = 0.1;

const SURFACE_TOKEN: Partial<Record<ColorKey, keyof Palette>> = {
  background: "background",
  card: "card",
  muted: "muted",
  primary: "primary",
  accent: "accent",
};

/** Every text colour, what it is drawn on, and how readable it must be. */
const DERIVED: Derived[] = [
  {
    tokens: ["--foreground"],
    own: "foreground",
    from: (_colors, base) => base.foreground,
    on: ["background"],
    target: TEXT_CONTRAST,
  },
  {
    tokens: ["--card-foreground", "--popover-foreground"],
    own: "cardForeground",
    from: (colors, base) => colors.foreground ?? base["card-foreground"],
    on: ["card"],
    target: TEXT_CONTRAST,
  },
  {
    tokens: ["--secondary-foreground"],
    from: (colors, base) => colors.foreground ?? base["secondary-foreground"],
    on: ["muted"],
    target: TEXT_CONTRAST,
  },
  {
    tokens: ["--muted-foreground"],
    own: "mutedForeground",
    from: (_colors, base) => base["muted-foreground"],
    on: ["background", "card", "muted"],
    target: TEXT_CONTRAST,
  },
  {
    tokens: ["--primary-foreground", "--sidebar-primary-foreground"],
    own: "primaryForeground",
    from: (colors, base) =>
      clearestOn(colors.primary ?? base.primary, [
        base["primary-foreground"],
        base.foreground,
        base.background,
      ]),
    on: ["primary"],
    target: TEXT_CONTRAST,
  },
  {
    tokens: ["--accent-foreground"],
    own: "accentForeground",
    from: (colors, base) =>
      clearestOn(colors.accent ?? base.accent, [
        colors.foreground ?? base["accent-foreground"],
        base.foreground,
        base.background,
      ]),
    on: ["accent"],
    target: TEXT_CONTRAST,
  },
  {
    tokens: ["--success"],
    own: "success",
    from: (_colors, base) => base.success,
    on: ["background", "card"],
    target: TEXT_CONTRAST,
    tint: STATE_TINT,
  },
  {
    tokens: ["--warning"],
    own: "warning",
    from: (_colors, base) => base.warning,
    on: ["background", "card"],
    target: TEXT_CONTRAST,
    tint: STATE_TINT,
  },
  {
    tokens: ["--destructive"],
    own: "destructive",
    from: (_colors, base) => base.destructive,
    on: ["background", "card"],
    target: TEXT_CONTRAST,
    tint: STATE_TINT,
  },
];

/**
 * The custom properties a theme sets in this mode. Nothing for no theme: the artifact is drawn in
 * OpenBot's design system as it is.
 */
export function resolveThemeVariables(
  theme: ThemeOverride | undefined,
  mode: Mode,
): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!theme) return vars;
  const colors = colorsFor(theme, mode);
  const fill = fillScheme(theme, mode);
  const base = scheme[fill];
  // The theme's surface belongs to the other scheme: the artifact is drawn in that one throughout.
  const flipped = fill !== mode;
  if (flipped) {
    for (const [token, value] of Object.entries(base)) {
      if (token === "empty-pattern-color") continue;
      vars[`--${token}`] = value;
    }
  }
  for (const [key, names] of Object.entries(THEME_TOKENS)) {
    const value = colors[key as ColorKey];
    if (value) for (const name of names) vars[name] = value;
  }
  colors.chart?.forEach((value, index) => {
    vars[`--chart-${index + 1}`] = value;
  });

  const surface = (key: ColorKey): string =>
    colors[key] ?? base[SURFACE_TOKEN[key] as keyof Palette];
  /** A colour is worked out only when what it sits on changed: else OpenBot's is right already. */
  const changed = (on: ColorKey[]) =>
    flipped || on.some((key) => !!colors[key]);

  for (const item of DERIVED) {
    if (item.own && colors[item.own]) continue;
    if (!changed(item.on)) continue;
    const value = readableOn(
      item.from(colors, base),
      item.on.map(surface),
      item.target,
      item.tint,
    );
    for (const name of item.tokens) vars[name] = value;
  }
  /*
   * THE BRAND COLOUR DRAWN AS INK READS ON THE SURFACES (16 Dec 2026). A deck's icons, step arrows,
   * stat callouts and the centre of its rings draw the brand colour on the slide, not as a fill under
   * text. GPT-6.2 Sol's finance review kept its dark navy primary in its dark layer, and those all
   * but vanished on the dark slides. So the brand colour as ink is its nearest shade that reads at
   * 3:1 (WCAG 2.1's bar for large text and graphics, 1.4.3 and 1.4.11) on the background, the cards
   * and muted, and the brand colour itself stays the fill. Unchanged when it reads already.
   */
  if (changed(["primary", "background", "card", "muted"]))
    vars["--artifact-primary-ink"] = readableOn(
      colors.primary ?? base.primary,
      [surface("background"), surface("card"), surface("muted")],
      GRAPHIC_CONTRAST,
    );
  // Chart colours the theme doesn't name: visible on the cards they are drawn on.
  if (changed(["card", "background"])) {
    CHART_TOKENS.forEach((token, index) => {
      if (colors.chart?.[index]) return;
      vars[`--${token}`] = readableOn(
        base[token],
        [surface("card"), surface("background")],
        GRAPHIC_CONTRAST,
      );
    });
  }
  return vars;
}
