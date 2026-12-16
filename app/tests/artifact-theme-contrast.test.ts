import { describe, expect, test } from "bun:test";
import type { ThemeOverride } from "@openbot/shared/artifacts/kinds";
import { type Mode, scheme } from "@openbot/tokens/scheme";
import {
  ColorSpace,
  contrastWCAG21,
  OKLab,
  OKLCH,
  parse,
  sRGB,
  sRGB_Linear,
  to,
  XYZ_D65,
} from "colorjs.io/fn";
import { themeVariables } from "@/components/artifacts/kinds/theme";

for (const space of [XYZ_D65, sRGB_Linear, sRGB, OKLab, OKLCH])
  ColorSpace.register(space);

const TEXT_CONTRAST = 4.5;
const GRAPHIC_CONTRAST = 3;

/** WCAG 2.1 contrast, by Color.js, with a translucent colour laid over what is under it. */
function contrastRatio(foreground: string, background: string): number {
  const flat = (colour: string, under: number[]) => {
    const { coords, alpha = 1 } = to(parse(colour), "srgb");
    return coords.map(
      (part, index) =>
        (part ?? 0) * (alpha ?? 1) + (under[index] ?? 1) * (1 - (alpha ?? 1)),
    );
  };
  const back = flat(background, [1, 1, 1]);
  const fore = flat(foreground, back);
  return contrastWCAG21(
    { space: sRGB, coords: fore as [number, number, number], alpha: 1 },
    { space: sRGB, coords: back as [number, number, number], alpha: 1 },
  );
}

/** `colour` at `alpha` over `ground`, as one opaque colour (a `bg-success/10` tint). */
function mixOver(colour: string, alpha: number, ground: string): string {
  const top = to(parse(colour), "srgb").coords;
  const under = to(parse(ground), "srgb").coords;
  const mixed = top.map(
    (part, index) => (part ?? 0) * alpha + (under[index] ?? 0) * (1 - alpha),
  );
  return `rgb(${mixed.map((part) => Math.round(part * 255)).join(" ")})`;
}

/** The colours a theme sets in a mode (its radius and font are not colours). */
function resolveThemeVariables(theme: ThemeOverride | undefined, mode: Mode) {
  const vars = themeVariables(theme, mode === "dark");
  delete vars["--radius"];
  delete vars["--artifact-heading-font"];
  return vars;
}

/**
 * A person's theme stays readable in light and in dark (WCAG 2.1 AA).
 *
 * THE BUG. A Bot asked for "a serif font and dark green" made a deck whose theme set a cream
 * background and a dark green brand, and no text colour. In dark mode the app's dark tokens
 * supplied the text: near-white words on cream, unreadable, in the panel, full screen and when
 * presenting. The same with any theme that set a surface and left the text to OpenBot.
 *
 * THE RULE. The person's colours are kept exactly; their surfaces apply in both modes; every text
 * colour they leave out is derived to read at 4.5:1 on what it sits on; chart colours they leave
 * out read at 3:1 on the cards. A colour they chose is never moved.
 */

/** The deck's theme, as the end-to-end test's Bot wrote it (a 5-slide loose-leaf tea pitch). */
const CREAM: ThemeOverride = {
  fontFamily: "Georgia, serif",
  colors: { primary: "#173d2a", background: "#f7f6ef", accent: "#597b61" },
};

/** A dark brand: a navy page and a sky-blue accent, with nothing set for dark mode. */
const NAVY: ThemeOverride = {
  colors: { background: "#0b1b33", card: "#12284a", primary: "#38bdf8" },
};

/** Only a brand colour, a light one, so white text on it fails. */
const PRIMARY_ONLY: ThemeOverride = { colors: { primary: "#facc15" } };

/** Only a deep brand colour, so the dark scheme's near-black text on it fails. */
const DEEP_PRIMARY_ONLY: ThemeOverride = { colors: { primary: "#173d2a" } };

/** The same cream written as the other colour functions a theme may use. */
const CREAM_FUNCTIONS: ThemeOverride = {
  colors: {
    background: "oklch(0.97 0.012 100)",
    card: "hsl(48 33% 99%)",
    muted: "rgb(236 233 220)",
    primary: "oklch(0.33 0.06 155)",
  },
};

/** A cream page with a light card and quiet fill and a mid-tone accent the person chose. */
const CREAM_ALL_SURFACES: ThemeOverride = {
  colors: {
    background: "#f7f6ef",
    card: "#fffdf7",
    muted: "#ece8da",
    accent: "#c9a86a",
    primary: "#8a5a2b",
  },
};

const THEMES = {
  cream: CREAM,
  navy: NAVY,
  "primary only": PRIMARY_ONLY,
  "deep primary only": DEEP_PRIMARY_ONLY,
  "cream in colour functions": CREAM_FUNCTIONS,
  "cream with every surface": CREAM_ALL_SURFACES,
};

/** What a custom property is inside the artifact: the theme's, else the app's for that mode. */
function effective(vars: Record<string, string>, mode: Mode) {
  return (token: string) =>
    vars[`--${token}`] ?? scheme[mode][token as keyof (typeof scheme)[Mode]];
}

/** Every text colour, and every surface it is drawn on. */
const TEXT_ON: [string, string[]][] = [
  ["foreground", ["background"]],
  ["card-foreground", ["card"]],
  ["popover-foreground", ["popover"]],
  ["secondary-foreground", ["secondary"]],
  ["muted-foreground", ["background", "card", "muted"]],
  ["primary-foreground", ["primary"]],
  ["accent-foreground", ["accent"]],
];

describe("a theme's text reads in light and in dark", () => {
  for (const [name, theme] of Object.entries(THEMES))
    for (const mode of ["light", "dark"] as const)
      test(`${name}, ${mode}`, () => {
        const vars = resolveThemeVariables(theme, mode);
        const token = effective(vars, mode);
        for (const [text, surfaces] of TEXT_ON)
          for (const surface of surfaces)
            expect({
              text,
              surface,
              readable:
                contrastRatio(token(text), token(surface)) >= TEXT_CONTRAST,
            }).toEqual({ text, surface, readable: true });
        // Good, warning and bad, worked out for the theme's surfaces: read on the card, and on
        // their own badge's tint (10% of themselves over the card).
        for (const state of ["success", "warning", "destructive"]) {
          const value = vars[`--${state}`];
          if (!value) continue;
          const card = token("card");
          const badge = mixOver(value, 0.1, card);
          expect({
            state,
            readable:
              contrastRatio(value, card) >= TEXT_CONTRAST &&
              contrastRatio(value, badge) >= TEXT_CONTRAST,
          }).toEqual({ state, readable: true });
        }
        // The colours the person chose are theirs, exactly, in both modes.
        for (const [key, value] of Object.entries(theme.colors ?? {})) {
          if (key === "chart" || typeof value !== "string") continue;
          const property = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
          expect(token(property)).toBe(value);
        }
      });
});

test("a cream deck stays cream in dark mode, with dark text and OpenBot's light cards", () => {
  const vars = resolveThemeVariables(CREAM, "dark");
  expect(vars["--background"]).toBe("#f7f6ef");
  expect(vars["--card"]).toBe(scheme.light.card);
  // Before: the dark scheme's foreground (oklch 0.956) on cream, about 1.1:1.
  expect(contrastRatio(scheme.dark.foreground, "#f7f6ef")).toBeLessThan(1.5);
  expect(
    contrastRatio(vars["--foreground"] as string, "#f7f6ef"),
  ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
});

test("a navy theme is navy in light mode too, with light text", () => {
  const vars = resolveThemeVariables(NAVY, "light");
  expect(vars["--background"]).toBe("#0b1b33");
  expect(
    contrastRatio(vars["--foreground"] as string, "#0b1b33"),
  ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  expect(
    contrastRatio(vars["--muted-foreground"] as string, "#12284a"),
  ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
});

test("the theme's own dark layer wins in dark mode", () => {
  const vars = resolveThemeVariables(
    { ...CREAM, dark: { background: "#14231b", foreground: "#e9efe9" } },
    "dark",
  );
  expect(vars["--background"]).toBe("#14231b");
  expect(vars["--foreground"]).toBe("#e9efe9");
  expect(
    contrastRatio(vars["--muted-foreground"] as string, "#14231b"),
  ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
});

test("only a brand colour: text on it and the colour drawn as ink are derived, and nothing else is touched", () => {
  for (const mode of ["light", "dark"] as const) {
    const vars = resolveThemeVariables(PRIMARY_ONLY, mode);
    expect(Object.keys(vars).sort()).toEqual(
      [
        "--artifact-primary-ink",
        "--primary",
        "--primary-foreground",
        "--ring",
        "--sidebar-primary",
        "--sidebar-primary-foreground",
      ].sort(),
    );
    expect(
      contrastRatio(vars["--primary-foreground"] as string, "#facc15"),
    ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  }
});

test("chart colours: the person's are kept even when faint; OpenBot's are held to 3:1 on the cards", () => {
  const faint: ThemeOverride = {
    colors: { background: "#f7f6ef", chart: ["#f0eedd"] },
  };
  for (const mode of ["light", "dark"] as const) {
    const vars = resolveThemeVariables(faint, mode);
    const token = effective(vars, mode);
    expect(vars["--chart-1"]).toBe("#f0eedd");
    for (const index of [2, 3, 4, 5])
      expect(
        contrastRatio(token(`chart-${index}`), token("card")),
      ).toBeGreaterThanOrEqual(GRAPHIC_CONTRAST);
  }
});

test("no theme sets nothing", () => {
  expect(resolveThemeVariables(undefined, "dark")).toEqual({});
  expect(resolveThemeVariables({}, "light")).toEqual({});
});
