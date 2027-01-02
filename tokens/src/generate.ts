import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssColorToRgb, oklchToHex, toHex } from "./color";
import {
  ADDED,
  RADII,
  SHADOWS,
  SIZES,
  SURFACES,
  TYPE,
  WEIGHTS,
} from "./redesign";
import { redesignStylesheet } from "./redesign-css";
import { MEANING, type Mode, scheme, TOKENS, type Token } from "./scheme";
import { REGIONS, WHOLE_FILES } from "./targets";

/**
 * What every copy of the scheme should hold, worked out from scheme.ts. `bun run tokens:generate`
 * writes it, and tokens/tests/generated.test.ts compares it with what is checked in.
 *
 * A copy is either a whole file the generator owns, or a region inside a hand-written file,
 * between two marker comments:
 *
 *   / * tokens/src/scheme.ts, light: background foreground card (bun run tokens:generate) * /
 *   --background: oklch(...);
 *   ...
 *   / * end of tokens/src/scheme.ts * /
 *
 * `all` names every token. An entry written `field=token` writes a Rust struct field holding the
 * token as an RGB tuple, for the desktop app's native first paint. One written `--name=token` writes
 * a CSS custom property under another library's name (OpenBot Mobile's HeroUI Native names);
 * otherwise a line is a CSS custom property under the token's own name. The region keeps the start
 * marker's indent.
 *
 * A region marked `tokens/src/redesign.ts` (and ended `end of tokens/src/redesign.ts`) takes the new
 * design's values (redesign.ts: its surfaces, then the colors it adds), and the scheme's where the
 * new design keeps them: for a surface drawn only in the new design, such as OpenBot Desktop's
 * windows from 1.5, which no server switch reaches.
 */

const START =
  /tokens\/src\/(scheme|redesign)\.ts, (light|dark): (.+?) \(bun run tokens:generate\)/;
const END = {
  scheme: /end of tokens\/src\/scheme\.ts/,
  redesign: /end of tokens\/src\/redesign\.ts/,
};

type Source = keyof typeof END;

function token(name: string): Token {
  if (!(name in MEANING))
    throw new Error(`not a token in tokens/src/scheme.ts: ${name}`);
  return name as Token;
}

/**
 * `name`'s value in `mode`: the scheme's, or the new design's where it has one, its hex in lower case
 * as the formatter writes CSS.
 */
function tokenValue(source: Source, mode: Mode, name: string) {
  if (source === "redesign") {
    const own = (SURFACES[name] ?? ADDED[name])?.[mode];
    if (own)
      return own.replace(/#[0-9a-f]{3,8}\b/gi, (hex) => hex.toLowerCase());
  }
  return scheme[mode][token(name)];
}

/**
 * A color as an RGB copy can hold it, which has no opacity: a translucent one (a line drawn as the
 * text color at 12%) is blended over the surface it is drawn on there, rather than written at full
 * strength: the mode's `card`, or in the new design its canvas.
 */
function opaque(source: Source, mode: Mode, value: string) {
  const color = cssColorToRgb(value);
  if (color.alpha === 1) return color;
  const under = cssColorToRgb(
    source === "redesign"
      ? tokenValue(source, mode, "background")
      : scheme[mode].card,
  );
  const blend = (top: number, below: number) =>
    Math.round(top * color.alpha + below * (1 - color.alpha));
  return {
    r: blend(color.r, under.r),
    g: blend(color.g, under.g),
    b: blend(color.b, under.b),
  };
}

function regionLines(
  mode: Mode,
  entries: string,
  indent: string,
  source: Source = "scheme",
) {
  const names = entries.trim() === "all" ? TOKENS : entries.trim().split(/\s+/);
  return names.map((entry) => {
    const [field, name] = entry.includes("=")
      ? entry.split("=")
      : [undefined, entry];
    const value = tokenValue(source, mode, name as string);
    if (!field) return `${indent}--${name}: ${value};`;
    // `--surface=card`: a CSS property under another library's name, holding the scheme's token.
    if (field.startsWith("--")) return `${indent}${field}: ${value};`;
    const { r, g, b } = opaque(source, mode, value);
    const hex = (n: number) => `0x${n.toString(16).padStart(2, "0")}`;
    return `${indent}${field}: (${hex(r)}, ${hex(g)}, ${hex(b)}),`;
  });
}

/** A hand-written file with each of its regions filled from the scheme. */
export function fillRegions(text: string, file: string) {
  const lines = text.split("\n");
  const out: string[] = [];
  let found = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    out.push(line);
    const start = START.exec(line);
    if (!start) continue;
    const source = start[1] as Source;
    const end = lines.findIndex((next, j) => j > i && END[source].test(next));
    if (end < 0)
      throw new Error(
        `${file}: a tokens region at line ${i + 1} has no end marker`,
      );
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    out.push(
      ...regionLines(start[2] as Mode, start[3] as string, indent, source),
    );
    out.push(lines[end] as string);
    i = end;
    found++;
  }
  if (!found) throw new Error(`${file}: no tokens region`);
  return out.join("\n");
}

/** OpenBot Mobile's copy: hex, since React Native draws no `oklch()`. */
function mobileScheme() {
  const palette = (mode: Mode) =>
    TOKENS.map(
      (name) =>
        // Quoted only where it must be, as the formatter writes it.
        `    ${/^[a-z]+$/.test(name) ? name : JSON.stringify(name)}: "${oklchToHex(scheme[mode][name])}",`,
    ).join("\n");
  return `// Written by \`bun run tokens:generate\` from tokens/src/scheme.ts. Don't edit it: change the scheme there.

/** OpenBot's color scheme, light and dark, in hex: React Native draws no \`oklch()\`. */
export const scheme = {
  light: {
${palette("light")}
  },
  dark: {
${palette("dark")}
  },
} as const;

export type Token = keyof typeof scheme.light;
`;
}

/**
 * The web app's manifest: its name and its icons (app/scripts/web-icons.ts writes them) for a
 * phone's home screen or an installed app, and the light page's ground for the colors a phone
 * paints around it. JSON has no comments, so it is written whole rather than as a region.
 */
function webManifest(staging = false) {
  const background = oklchToHex(scheme.light.background);
  const icon = (size: number, maskable: boolean) => ({
    src: `/icon-${maskable ? "maskable-" : ""}${size}${staging ? "-staging" : ""}.png`,
    sizes: `${size}x${size}`,
    type: "image/png",
    ...(maskable ? { purpose: "maskable" } : {}),
  });
  /*
   * `display: standalone` makes OpenBot added to a phone's Home Screen an app of its own, which is
   * also what lets an iPhone or iPad give it push notifications (Settings, Notifications). `id` and
   * `scope` say it is one app, the whole of this address.
   */
  const manifest = {
    id: "/",
    name: "OpenBot",
    short_name: "OpenBot",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: background,
    theme_color: background,
    icons: [
      icon(192, false),
      icon(512, false),
      icon(192, true),
      icon(512, true),
    ],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * The tokens of an artifact's page: every color, light on `:root` and dark on `.dark`, and the
 * corner radius every rounded corner is worked out from. A page runs in a sandboxed frame without
 * the app's stylesheets, so the artifacts kit (app/scripts/build-artifacts-kit.ts) gives it this.
 * The radius is the web app's own, read from app/src/theme.css, so the two can't drift apart.
 */
function artifactTokens(root: string) {
  const theme = readFileSync(join(root, "app/src/theme.css"), "utf8");
  const radius = /:root\s*{[^}]*?--radius:\s*([^;]+);/.exec(theme)?.[1]?.trim();
  if (!radius) throw new Error("app/src/theme.css: no --radius on :root");
  const block = (selector: string, mode: Mode, extra: string[]) =>
    [
      `${selector} {`,
      `  color-scheme: ${mode};`,
      ...regionLines(mode, "all", "  "),
      ...extra,
      "}",
    ].join("\n");
  return `/* Written by \`bun run tokens:generate\` from tokens/src/scheme.ts. Don't edit it: change the scheme there. */

${block(":root", "light", [`  --radius: ${radius};`])}

${block(".dark", "dark", [])}
`;
}

/**
 * The new design's names for text sizes, corners and shadows, without their values: what `cn()`
 * (app/src/lib/utils.ts) needs to tell the theme's classes apart. Every page a Bot builds carries
 * `cn()` through the artifacts kit, so it reads these and never the values beside them.
 */
function redesignNames() {
  const list = (names: readonly string[]) =>
    `[\n${names.map((name) => `  ${JSON.stringify(name)},`).join("\n")}\n]`;
  return `// Written by \`bun run tokens:generate\` from tokens/src/redesign.ts. Don't edit it: change the tokens there.

/**
 * The new design's names, without their values (tokens/src/redesign.ts): for code that tells the
 * theme's classes apart and draws nothing, such as \`cn()\`, which every page a Bot builds carries
 * through the artifacts kit.
 */

/** The keys of \`TYPE\`: the type styles, each also a text size. */
export const TYPE_NAMES = ${list(Object.keys(TYPE))} as const;

/** \`SIZES\`, as the class writes them: the text sizes written by number (\`text-13\`). */
export const SIZE_NAMES = ${list(SIZES.map(String))} as const;

/** The keys of \`RADII\`: the corners. */
export const RADIUS_NAMES = ${list(Object.keys(RADII))} as const;

/** The keys of \`SHADOWS\`: the shadows. */
export const SHADOW_NAMES = ${list(Object.keys(SHADOWS))} as const;
`;
}

const WHOLE: Record<(typeof WHOLE_FILES)[number], (root: string) => string> = {
  "tokens/src/redesign-names.ts": () => redesignNames(),
  "mobile/src/scheme.ts": mobileScheme,
  "app/public/manifest.webmanifest": () => webManifest(),
  // OpenBot Cloud's staging copy: the same app, its icons in grey (app/scripts/web-icons.ts).
  "app/public/manifest-staging.webmanifest": () => webManifest(true),
  "app/src/lib/artifacts/tokens.css": artifactTokens,
  "app/src/redesign.css": redesignStylesheet,
  "mobile/src/finishes.ts": (root) => mobileCopy(root, "finishes"),
  "mobile/src/finish-lighting.ts": (root) =>
    mobileCopy(root, "finish-lighting"),
  "mobile/src/redesign-palette.ts": () => mobileRedesignPalette(),
  "mobile/src/redesign-weights.ts": () => mobileRedesignWeights(),
};

/**
 * The new design's font weights for OpenBot Mobile, which can't import this package: the phone
 * draws each from Inter's variable face (mobile/src/components/weight.ts).
 */
function mobileRedesignWeights() {
  const rows: string[] = [];
  for (let at = 0; at < WEIGHTS.length; at += 15)
    rows.push(`  ${WEIGHTS.slice(at, at + 15).join(", ")},`);
  return `// Written by \`bun run tokens:generate\` from tokens/src/redesign.ts. Don't edit it: change the weights there.

/**
 * Every font weight the new design uses (tokens/src/redesign.ts), each drawn exactly from Inter's
 * variable face under the \`redesign\` switch: \`<Text weight={560}>\` (./components/weight.ts).
 */
export const REDESIGN_WEIGHTS = [
${rows.join("\n")}
] as const;

/** A weight of the new design's. */
export type RedesignWeight = (typeof REDESIGN_WEIGHTS)[number];
`;
}

/**
 * The new design's surfaces and added colors for OpenBot Mobile, light and dark, each worked out to
 * a hex the phone can draw (React Native has no `color-mix()` or `oklch()`).
 */
function mobileRedesignPalette() {
  const names = [...Object.keys(SURFACES), ...Object.keys(ADDED)].filter(
    (name) => name !== "saturation",
  );
  const mode = (m: Mode) =>
    names
      .map((name) => {
        const value = (SURFACES[name] ?? ADDED[name])?.[m] as string;
        const key = /^[a-z]+$/.test(name) ? name : JSON.stringify(name);
        return `    ${key}: ${JSON.stringify(toHex(cssColorToRgb(value)))},`;
      })
      .join("\n");
  return `// Written by \`bun run tokens:generate\` from tokens/src/redesign.ts. Don't edit it: change the values there.

/**
 * The new design's surfaces and the colors it adds (tokens/src/redesign.ts), light and dark, each as
 * a hex the phone can draw. Use these under the \`redesign\` switch; outside it, the scheme's colors.
 */
export const REDESIGN_PALETTE = {
  light: {
${mode("light")}
  },
  dark: {
${mode("dark")}
  },
} as const;

export type RedesignColor = keyof (typeof REDESIGN_PALETTE)["light"];
`;
}

/** OpenBot Mobile's copy of a finishes file (the table, the materials' lighting): word for word. */
function mobileCopy(root: string, name: "finishes" | "finish-lighting") {
  const source = readFileSync(join(root, `tokens/src/${name}.ts`), "utf8");
  const what = name === "finishes" ? "the finishes" : "the lighting";
  return `// Written by \`bun run tokens:generate\` from tokens/src/${name}.ts. Don't edit it: change ${what} there.\n\n${source}`;
}

/** Every generated file, by its path from the repository root, as it should be. */
export function generate(root: string) {
  const files = new Map<string, string>();
  for (const file of REGIONS) {
    files.set(file, fillRegions(readFileSync(join(root, file), "utf8"), file));
  }
  for (const file of WHOLE_FILES) files.set(file, WHOLE[file](root));
  return files;
}
