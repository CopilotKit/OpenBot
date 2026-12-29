import { describe, expect, test } from "bun:test";
import { HTML_DESIGN_GUIDE } from "../../shared/html-design-guide";
import { oklchToHex } from "../src/color";
import { type Mode, scheme } from "../src/scheme";

/*
 * A Bot that draws its own HTML can't read the app's stylesheet, so its guide spells the chart
 * colours out as hex. It once spelled out five greys after the app's charts had moved to colour,
 * and every chart a Bot drew came out grey beside the app's. These hold the guide to the scheme.
 */

const SERIES = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5"] as const;
const MODES: Mode[] = ["light", "dark"];

function guideSeries(mode: Mode): string[] {
  const charts = HTML_DESIGN_GUIDE.split("\n\n").find((block) =>
    block.startsWith("CHARTS."),
  );
  const match = charts?.match(
    new RegExp(`${mode} ((?:#[0-9a-f]{6}(?:, )?){5})`, "i"),
  );
  return match?.[1]?.split(", ").map((hex) => hex.toLowerCase()) ?? [];
}

describe("the HTML drawing guide's chart colours", () => {
  for (const mode of MODES) {
    test(`are the scheme's chart series in ${mode}, in order`, () => {
      expect(guideSeries(mode)).toEqual(
        SERIES.map((name) => oklchToHex(scheme[mode][name]).toLowerCase()),
      );
    });
  }

  test("never tell a Bot to draw a chart in greys", () => {
    expect(HTML_DESIGN_GUIDE).not.toMatch(/steps of grey, not a rainbow/i);
    expect(HTML_DESIGN_GUIDE).not.toMatch(/#d4d4d4, #737373, #525252/i);
  });
});
