/**
 * Every weight the new design uses draws on the phone: Inter's variable face is in the app, loaded under the name
 * weightStyle asks for, and its weight axis reaches each of tokens/src/redesign.ts's WEIGHTS, so `<Text weight={560}>`
 * is drawn at 560 and never rounded to one of today's four faces. The face is the web app's Inter: the same weight axis
 * and the optical size held where the web's file holds it (no axis of its own), from scripts/inter-variable.py.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WEIGHTS } from "../../tokens/src/redesign";
import { INTER_VARIABLE, weightStyle } from "../src/components/weight";
import { REDESIGN_WEIGHTS } from "../src/redesign-weights";

const MOBILE = join(import.meta.dir, "..");
const FONT = readFileSync(join(MOBILE, "assets/fonts/InterVariable.ttf"));

/** An OpenType font's tables, by tag. */
function tables(font: Buffer): Map<string, Buffer> {
  const count = font.readUInt16BE(4);
  const found = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = font.toString("latin1", at, at + 4);
    const offset = font.readUInt32BE(at + 8);
    const length = font.readUInt32BE(at + 12);
    found.set(tag, font.subarray(offset, offset + length));
  }
  return found;
}

/** The font's variation axes (fvar): tag, least, default and most. */
function axes(fvar: Buffer) {
  const first = fvar.readUInt16BE(4);
  const count = fvar.readUInt16BE(8);
  const size = fvar.readUInt16BE(10);
  const fixed = (at: number) => fvar.readInt32BE(at) / 65536;
  return Array.from({ length: count }, (_, i) => {
    const at = first + i * size;
    return {
      tag: fvar.toString("latin1", at, at + 4),
      min: fixed(at + 4),
      default: fixed(at + 8),
      max: fixed(at + 12),
    };
  });
}

/** The font's Windows (Unicode) name of one ID. */
function name(table: Buffer, id: number): string | undefined {
  const count = table.readUInt16BE(2);
  const strings = table.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    if (table.readUInt16BE(at) !== 3 || table.readUInt16BE(at + 6) !== id)
      continue;
    const length = table.readUInt16BE(at + 8);
    const offset = strings + table.readUInt16BE(at + 10);
    return Buffer.from(table.subarray(offset, offset + length))
      .swap16()
      .toString("utf16le");
  }
  return undefined;
}

test("the phone's weights are the design's", () => {
  expect([...REDESIGN_WEIGHTS]).toEqual([...WEIGHTS]);
});

test("Inter's variable face reaches every weight the design uses, as the web's Inter does", () => {
  const font = tables(FONT);
  const fvar = font.get("fvar");
  const names = font.get("name");
  if (!fvar || !names)
    throw new Error("InterVariable.ttf has no fvar or name table");
  // Only the weight axis: the optical size is held at 14, as in the web app's Inter (@fontsource-variable/inter wght).
  const [wght, ...others] = axes(fvar);
  expect(others).toEqual([]);
  expect(wght).toEqual({ tag: "wght", min: 100, default: 400, max: 900 });
  for (const weight of WEIGHTS) {
    const settings = weightStyle(weight).fontVariationSettings;
    expect(settings).toBe(`'wght' ${weight}`);
    expect(weight).toBeGreaterThanOrEqual(wght?.min ?? Number.NaN);
    expect(weight).toBeLessThanOrEqual(wght?.max ?? Number.NaN);
  }
  // Its own name, not the static Inter_400Regular's "Inter-Regular": iOS registers one font of a name.
  expect(name(names, 6)).toBe("InterVariable");
});

test("the app loads the variable face under the name weightStyle draws with", () => {
  const layout = readFileSync(join(MOBILE, "app/_layout.tsx"), "utf8");
  expect(layout).toContain(
    '[INTER_VARIABLE]: require("../assets/fonts/InterVariable.ttf")',
  );
  for (const weight of WEIGHTS)
    expect(weightStyle(weight).fontFamily).toBe(INTER_VARIABLE);
});
