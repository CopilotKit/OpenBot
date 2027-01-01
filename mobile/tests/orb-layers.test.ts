/**
 * The phone draws a Bot's orb as the web app does, in every finish, light and dark: the same
 * layers in the same order, the same paint, the same silk picture turned the same way and blended in
 * soft light, and a Bot's finish and tilt chosen by the same rule.
 *
 * FOUND IN THE REDESIGN: the phone's orb drew the web orb's gradients but no silk, so every Bot was
 * a plain gradient ball beside the design's swirled one, and its gallery drew a seed's eight palettes
 * with the new design off, five colours with teal twice. The test held the phone's numbers to the
 * web's (orb-palette.test.ts), never the drawing, so a layer the phone left out went unseen. Then the
 * gallery still drew rows of old-palette orbs and a seventeenth finish under the sixteen, so the tests
 * at the end hold every orb on the phone to the one finish drawing, with its Bot's saved finish.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { createElement as CreateElement } from "react";
import type { renderToStaticMarkup as RenderToStaticMarkup } from "react-dom/server";
import { FinishOrbArt } from "../../app/src/components/agents/bot-orb";
import { botFinish as webBotFinish } from "../../app/src/lib/finish";
import { silkSizeFor as webSilkSizeFor } from "../../shared/orb";
import { FINISH_NAMES, FINISHES } from "../src/finishes";
import { FINISH_SAMPLES } from "../src/orb-samples";
import {
  type OrbFill,
  type OrbLayers,
  orbLayers,
  placedInDrawing,
  silkSizeFor,
} from "../src/orb-layers";
import { botFinish } from "../src/orb-palette";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const MOBILE = join(import.meta.dir, "..");
const REPO = join(MOBILE, "..");

// The web orb is rendered with the web app's own React: with the phone's packages installed, a bare
// import here would take the phone's copy, and two Reacts in one render fail.
const fromApp = createRequire(join(REPO, "app/package.json"));
const { createElement } = fromApp("react") as {
  createElement: typeof CreateElement;
};
const { renderToStaticMarkup } = fromApp("react-dom/server") as {
  renderToStaticMarkup: typeof RenderToStaticMarkup;
};

type Element = {
  name: string;
  attributes: Record<string, string>;
  children: Element[];
};

/** React's static SVG markup as a tree: every tag and its attributes, no text. */
function parse(markup: string): Element {
  const root: Element = { name: "#root", attributes: {}, children: [] };
  const open: Element[] = [root];
  for (const [, closing, name, rest, self] of markup.matchAll(
    /<(\/?)([\w:-]+)([^>]*?)(\/?)>/g,
  )) {
    if (closing) {
      open.pop();
      continue;
    }
    const attributes: Record<string, string> = {};
    for (const [, key, value] of rest.matchAll(/([\w:-]+)="([^"]*)"/g))
      attributes[key] = value.replaceAll("&amp;", "&");
    const element = { name, attributes, children: [] };
    open.at(-1)?.children.push(element);
    if (!self) open.push(element);
  }
  return root;
}

const all = (element: Element, name: string): Element[] => [
  ...(element.name === name ? [element] : []),
  ...element.children.flatMap((child) => all(child, name)),
];

/** A colour as numbers, however it is written. */
function rgb(color: string): number[] {
  const css = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color);
  if (css) return css.slice(1).map(Number);
  let hex = color.replace("#", "");
  if (hex.length === 3) hex = [...hex].map((digit) => digit + digit).join("");
  if (!/^[0-9a-f]{6}$/i.test(hex)) throw new Error(`not a colour: ${color}`);
  return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
}

/** A layer as the test compares it: numbers, colours as numbers. */
const plain = (fill: OrbFill) => ({
  part: fill.part,
  transform: fill.transform,
  stops: fill.stops.map((stop) => ({
    offset: stop.offset,
    color: rgb(stop.color),
    opacity: stop.opacity,
  })),
  opacity: fill.opacity,
  box: fill.box,
});
const plainLayers = (layers: OrbLayers) => ({
  core: layers.core.map(plain),
  silk: layers.silk,
  glow: layers.glow.map(plain),
});

/** The web orb's drawing, read back into the phone's terms. */
function webLayers(markup: string) {
  const svg = parse(markup);
  const clip = all(svg, "clipPath")[0]?.attributes.id ?? "";
  const prefix = clip.slice(0, -1);
  const gradients = new Map(
    all(svg, "radialGradient").map((gradient) => [
      gradient.attributes.id,
      gradient,
    ]),
  );
  const fill = (rect: Element): OrbFill => {
    const id = /^url\(#(.+)\)$/.exec(rect.attributes.fill ?? "")?.[1] ?? "";
    const gradient = gradients.get(id);
    if (!gradient) throw new Error(`no gradient ${id}`);
    const { gradientTransform: transform, cx, cy, r } = gradient.attributes;
    // A placed gradient is the circle of radius .5 at the middle that the phone places too.
    if (transform) expect([cx, cy, r].map(Number)).toEqual([0.5, 0.5, 0.5]);
    const { width, height, transform: placed, opacity } = rect.attributes;
    return {
      part: id.slice(prefix.length),
      transform,
      stops: all(gradient, "stop").map((stop) => ({
        offset: Number(stop.attributes.offset),
        color: stop.attributes["stop-color"] ?? "",
        opacity: Number(stop.attributes["stop-opacity"] ?? 1),
      })),
      opacity: opacity === undefined ? undefined : Number(opacity),
      box: placed
        ? { width: Number(width), height: Number(height), transform: placed }
        : undefined,
    };
  };
  const [outer] = svg.children[0].children.filter((each) => each.name === "g");
  const core = outer.children.find((each) => each.name === "g");
  if (!core) throw new Error("no core group");
  expect(core.attributes.style).toContain("isolation:isolate");
  const image = core.children.find((each) => each.name === "image");
  if (!image) throw new Error("no silk");
  expect(image.attributes.style).toContain("mix-blend-mode:soft-light");
  const href = image.attributes.href ?? "";
  const [, folder, size] =
    /orb-silk\/(?:(metal-\d+)\/)?(\d+)\.webp$/.exec(href) ?? [];
  const tilt = /^rotate\((-?[\d.]+) 50 50\)$/.exec(
    image.attributes.transform ?? "",
  )?.[1];
  return plainLayers({
    core: core.children.filter((each) => each.name === "rect").map(fill),
    silk: {
      set: (folder ?? "colour") as OrbLayers["silk"]["set"],
      size: Number(size) as OrbLayers["silk"]["size"],
      tilt: Number(tilt),
    },
    glow: outer.children.filter((each) => each.name === "rect").map(fill),
  });
}

const SIZES = [20, 28, 36, 40, 56, 72, 120];

test("every finish's orb is the web's, layer for layer, light and dark, at every size", () => {
  expect(FINISHES).toHaveLength(16);
  for (const finish of FINISHES)
    for (const dark of [false, true])
      for (const size of SIZES)
        for (const tilt of [finish.tilt, -5]) {
          const web = webLayers(
            renderToStaticMarkup(
              createElement(FinishOrbArt, { finish, dark, size, tilt }),
            ),
          );
          const phone = plainLayers(orbLayers(finish, dark, tilt, size));
          expect({ finish: finish.name, dark, size, tilt, ...phone }).toEqual({
            finish: finish.name,
            dark,
            size,
            tilt,
            ...web,
          });
        }
});

/** An SVG transform's matrix, `matrix(a b c d e f)`, applied to a point. */
function apply(transform: string, [x, y]: [number, number]): [number, number] {
  const [a, b, c, d, e, f] = (/matrix\(([^)]*)\)/.exec(transform)?.[1] ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return [a * x + c * y + e, b * x + d * y + f];
}

test("each gradient lands where the web's does, placed in the drawing's own units", () => {
  // The web places a gradient in its rectangle's box; the phone can't (iOS draws that flat), so it
  // places it in the drawing's units, and every point of the gradient must land where the web's does.
  const points: [number, number][] = [
    [0.5, 0.5],
    [1, 0.5],
    [0.5, 1],
    [0, 0],
  ];
  for (const finish of FINISHES)
    for (const dark of [false, true]) {
      const web = webLayers(
        renderToStaticMarkup(
          createElement(FinishOrbArt, {
            finish,
            dark,
            size: 40,
            tilt: finish.tilt,
          }),
        ),
      );
      const phone = orbLayers(finish, dark, finish.tilt, 40);
      const pairs = [
        ...web.core.map((layer, at) => [layer, phone.core[at]] as const),
        ...web.glow.map((layer, at) => [layer, phone.glow[at]] as const),
      ];
      for (const [webLayer, phoneLayer] of pairs)
        for (const point of points) {
          const inBox = webLayer.transform
            ? apply(webLayer.transform, point)
            : point;
          const width = webLayer.box?.width ?? 100;
          const height = webLayer.box?.height ?? 100;
          const expected = [inBox[0] * width, inBox[1] * height];
          const actual = apply(placedInDrawing(phoneLayer), point);
          expect({
            finish: finish.name,
            part: webLayer.part,
            point,
            close: actual.every(
              (value, at) => Math.abs(value - expected[at]) < 1e-6,
            ),
          }).toEqual({
            finish: finish.name,
            part: webLayer.part,
            point,
            close: true,
          });
        }
    }
});

test("the phone picks the silk the web picks for every size", () => {
  for (let size = 8; size <= 400; size++)
    expect(silkSizeFor(size)).toBe(webSilkSizeFor(size));
});

test("a Bot's folds turn as on the web: a chosen finish's tilt, else its seed's", () => {
  for (const seed of [
    "",
    "general-assistant",
    "personal-assistant",
    "agent_0b7f2a3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c",
    "research",
    "engineer",
    "analyst",
    ...Array.from({ length: 200 }, (_, at) => `bot_${at}`),
  ])
    for (const saved of [null, "gold", "aurora"]) {
      const phone = botFinish(seed, saved);
      const web = webBotFinish(seed, saved);
      expect({ seed, saved, tilt: phone.tilt }).toEqual({
        seed,
        saved,
        tilt: web.tilt,
      });
    }
});

test("the phone carries the web's silk pictures, byte for byte", () => {
  const pictures = (root: string, folder = ""): string[] =>
    readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? pictures(root, join(folder, entry.name))
        : entry.name.endsWith(".webp")
          ? [join(folder, entry.name)]
          : [],
    );
  const web = join(REPO, "shared/orb-silk");
  const phone = join(MOBILE, "assets/orb-silk");
  const files = pictures(web).sort();
  // `bun app/scripts/metal-silk.ts` writes them again and copies them here.
  expect(pictures(phone).sort()).toEqual(files);
  for (const file of files)
    expect({
      file,
      same: readFileSync(join(web, file)).equals(
        readFileSync(join(phone, file)),
      ),
    }).toEqual({ file, same: true });
  // Every picture the phone's orb can name, it has.
  for (const finish of FINISHES)
    for (const size of SIZES) {
      const { set, size: at } = orbLayers(finish, false, 0, size).silk;
      expect(files).toContain(
        set === "colour" ? `${at}.webp` : join(set, `${at}.webp`),
      );
    }
});

test("the gallery shows all 16 finishes, one each, as saved finishes", () => {
  const drawn = FINISH_SAMPLES.map(
    (sample) => botFinish(sample.seed, sample.finish).finish.name,
  );
  expect(drawn).toEqual([...FINISH_NAMES]);
  expect(new Set(drawn).size).toBe(16);
  expect(
    FINISH_SAMPLES.every(
      (sample) => botFinish(sample.seed, sample.finish).chosen,
    ),
  ).toBe(true);
});

/** Every source file of the phone app: its screens and its code. */
function phoneSources(): { path: string; text: string }[] {
  const found: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(MOBILE, dir), {
      withFileTypes: true,
    })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(tsx?|jsx?)$/.test(entry.name))
        found.push({ path, text: readFileSync(join(MOBILE, path), "utf8") });
    }
  };
  walk("app");
  walk("src");
  return found;
}

/**
 * Where an orb may be drawn other than through BotOrb's finish drawing, and why. Nothing else may
 * paint an orb: a second drawing is how the phone came to show old palettes beside the finishes.
 */
const OWN_DRAWINGS: Record<string, string> = {
  "src/components/bot-orb.tsx": "the one Bot orb drawing",
  "src/orb-palette.ts": "the palettes BotOrb draws with the new design off",
  "src/launch.tsx": "OpenBot's own mark on the launch screen, not a Bot",
  "app/home.tsx": "OpenBot's own mark beside its name on Home, not a Bot",
};

test("no phone screen draws an orb of its own: every Bot orb is BotOrb's finish drawing", () => {
  const painters = phoneSources()
    .filter(({ text }) =>
      /RadialGradient|orbPalette\(|ORB_PALETTES|require\([^)]*(orb-silk|assets\/orb\.png)/.test(
        text,
      ),
    )
    .map(({ path }) => path)
    .sort();
  expect(painters).toEqual(Object.keys(OWN_DRAWINGS).sort());
});

test("every Bot orb on the phone is drawn with its Bot's saved finish", () => {
  // A Bot orb with no finish to give: only where there is no Bot behind it.
  const noBot: Record<string, string> = {
    "src/onboarding/terms.tsx": "OpenBot's welcome, before there is any Bot",
    "src/onboarding/flow.tsx": "OpenBot's welcome, before there is any Bot",
  };
  const orbs = phoneSources().flatMap(({ path, text }) =>
    [...text.matchAll(/<BotOrb\b([^>]*?)\/>/gs)].map((match) => ({
      path,
      props: match[1] ?? "",
    })),
  );
  expect(orbs.length).toBeGreaterThan(10);
  const wrong = orbs
    .filter(
      ({ path, props }) =>
        !/\bfinish=/.test(props) ||
        (/\bfinish=\{null\}/.test(props) && !(path in noBot)),
    )
    .map(
      ({ path, props }) => `${path}: <BotOrb${props.replace(/\s+/g, " ")}/>`,
    );
  expect(wrong).toEqual([]);
});

test("the gallery draws its Bot orbs in the new design: the sixteen finishes and nothing older", () => {
  const gallery = readFileSync(join(MOBILE, "app/gallery.tsx"), "utf8");
  const part = /title="Bot orbs">([\s\S]*?)<\/Part>/.exec(gallery)?.[1] ?? "";
  const inside =
    /<RedesignPreview offer=\{NEW_DESIGN\}>([\s\S]*)<\/RedesignPreview>/.exec(
      part,
    )?.[1] ?? "";
  // Every orb in the part sits inside the new design's preview.
  expect(inside.split("<BotOrb").length).toBeGreaterThan(1);
  expect(part.split("<BotOrb").length).toBe(inside.split("<BotOrb").length);
  // Each finish row gives the sixteen, one each, and no orb beyond them.
  const rows = [
    ...inside.matchAll(
      /<View className="flex-row flex-wrap[^"]*">([\s\S]*?)<\/View>/g,
    ),
  ].map((row) => row[1] ?? "");
  expect(rows.length).toBe(2);
  for (const row of rows) {
    expect(row.split("<BotOrb").length - 1).toBe(1);
    expect(row).toContain("FINISH_SAMPLES.map");
  }
});
