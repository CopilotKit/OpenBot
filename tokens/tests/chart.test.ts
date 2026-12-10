import { describe, expect, test } from "bun:test";
import { oklchToHex, oklchToRgb, parseOklch } from "../src/color";
import { type Mode, scheme } from "../src/scheme";

/*
 * The chart series are colours a person tells apart, drawn on a card. They were five grays of
 * slate: the first was 1.5:1 on a light card, the last nearly black on a dark one, and every chart
 * in the app was gray. These hold what a chart colour must be.
 */

const SERIES = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5"] as const;
const MODES: Mode[] = ["light", "dark"];

/** sRGB channels, 0 to 1, linear. */
function linear(color: string): [number, number, number] {
  const { r, g, b } = oklchToRgb(color);
  return [r, g, b].map((channel) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
}

/** WCAG 2 relative luminance and contrast ratio. */
function luminance(color: string) {
  const [r, g, b] = linear(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high as number) + 0.05) / ((low as number) + 0.05);
}

/** Linear sRGB to OKLab. */
function oklab([r, g, b]: number[]): number[] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * Dichromat vision, as Machado, Oliveira and Fernandes (2009) model it at full severity, applied to
 * linear sRGB. The same matrices colour-blindness simulators use.
 */
const VISION: Record<string, number[][] | null> = {
  typical: null,
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function seen(color: string, matrix: number[][] | null) {
  const rgb = linear(color);
  const shown = matrix
    ? matrix.map((row) =>
        Math.min(
          1,
          Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]),
        ),
      )
    : rgb;
  return oklab(shown);
}

describe("chart series colours", () => {
  for (const mode of MODES) {
    const palette = scheme[mode];

    test(`${mode}: every series is at least 3:1 against the card`, () => {
      const ratios = SERIES.map((token) => ({
        token,
        enough: contrast(palette[token], palette.card) >= 3,
      }));
      expect(ratios).toEqual(SERIES.map((token) => ({ token, enough: true })));
    });

    test(`${mode}: every series is clearly colourful, not a gray`, () => {
      const chroma = SERIES.map((token) => ({
        token,
        colourful: parseOklch(palette[token]).c >= 0.1,
      }));
      expect(chroma).toEqual(
        SERIES.map((token) => ({ token, colourful: true })),
      );
    });

    test(`${mode}: the five stay apart in typical vision and for protan, deutan and tritan`, () => {
      const closeTogether: string[] = [];
      for (const [vision, matrix] of Object.entries(VISION)) {
        const points = SERIES.map((token) => seen(palette[token], matrix));
        points.forEach((a, i) => {
          points.slice(i + 1).forEach((b, offset) => {
            // 0.08 in OKLab is about eight just-noticeable differences.
            const apart = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
            if (apart < 0.08)
              closeTogether.push(
                `${vision}: ${SERIES[i]} and ${SERIES[i + offset + 1]}`,
              );
          });
        });
      }
      expect(closeTogether).toEqual([]);
    });
  }
});

/*
 * The design's chart colours (its Semantic set's colors/charts, blue, apricot, green, rose and
 * lavender), in the order a chart takes them. Agreed on 2026-12-10 for the conversation's cards.
 */
test("the series are the design's chart colours, first to fifth, light and dark", () => {
  const hex = (mode: Mode) =>
    SERIES.map((token) => oklchToHex(scheme[mode][token]));
  expect({ light: hex("light"), dark: hex("dark") }).toEqual({
    light: ["#3966c7", "#cb6a02", "#089966", "#af6fa9", "#8479e0"],
    dark: ["#54a9e7", "#f4ab62", "#7bd1a2", "#da838e", "#ebbaff"],
  });
});
