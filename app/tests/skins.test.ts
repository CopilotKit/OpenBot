import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RENAMED_SKIN_IDS } from "@openbot/shared/user-preferences";
import { contrast, type Rgb } from "../../tokens/src/color";
import { TOKENS } from "../../tokens/src/scheme";
import { SKINS } from "../src/skins/registry";
import {
  applySkin,
  DEFAULT_SKIN,
  parseStoredSkin,
  reconcileSkin,
  SKIN_STORAGE_KEY,
} from "../src/skins/store";
import {
  SKIN_IDS,
  skinBotLook,
  skinDrawsOwnFrame,
  skinDrawsTopBar,
} from "../src/skins/types";
import { layered, skinColor } from "./skin-colors";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const skinned = SKIN_IDS.filter((id) => id !== DEFAULT_SKIN);

describe("skin frames", () => {
  test("skinDrawsOwnFrame agrees with which skins define a Frame", () => {
    for (const id of SKIN_IDS)
      expect(skinDrawsOwnFrame(id)).toBe(Boolean(SKINS[id].Frame));
  });

  test("skinDrawsTopBar and skinBotLook agree with the registry", () => {
    for (const id of SKIN_IDS) {
      expect(skinDrawsTopBar(id)).toBe(Boolean(SKINS[id].variant?.Top));
      expect(skinBotLook(id)).toBe(SKINS[id].botLook ?? "face");
    }
  });
});

describe("skin preference", () => {
  test("a stored skin is used only when OpenBot ships it", () => {
    for (const id of SKIN_IDS) expect(parseStoredSkin(id)).toBe(id);
    expect(parseStoredSkin(null)).toBe(DEFAULT_SKIN);
    expect(parseStoredSkin("")).toBe(DEFAULT_SKIN);
    expect(parseStoredSkin("retired-skin")).toBe(DEFAULT_SKIN);
  });

  test("choosing a skin stores it and names it on the document", () => {
    const writes: Array<[string, string]> = [];
    const roots: Array<string | null> = [];
    const effects = {
      setStoredValue: (key: string, value: string) => writes.push([key, value]),
      setRootSkin: (id: string | null) => roots.push(id),
    };

    applySkin("opendots", effects);
    applySkin(DEFAULT_SKIN, effects);

    expect(writes).toEqual([
      [SKIN_STORAGE_KEY, "opendots"],
      [SKIN_STORAGE_KEY, DEFAULT_SKIN],
    ]);
    // The default clears the attribute, so no skin's rules can match OpenBot's own look.
    expect(roots).toEqual(["opendots", null]);
  });

  test("a skin this build no longer ships is cleared from the document on load", () => {
    const roots: Array<string | null> = [];
    const setRootSkin = (id: string | null) => roots.push(id);

    expect(reconcileSkin("retired-skin", { setRootSkin })).toBe(DEFAULT_SKIN);
    expect(reconcileSkin("openfuse", { setRootSkin })).toBe("openfuse");
    expect(roots).toEqual([null, "openfuse"]);
  });

  test("a skin saved under the id it was renamed from is drawn as its new skin", () => {
    const roots: Array<string | null> = [];
    const setRootSkin = (id: string | null) => roots.push(id);

    for (const [old, now] of Object.entries(RENAMED_SKIN_IDS)) {
      expect(parseStoredSkin(old)).toBe(now);
      expect(reconcileSkin(old, { setRootSkin })).toBe(now);
    }
    expect(parseStoredSkin("openmuse")).toBe("openfuse");
    expect(roots).toEqual(Object.values(RENAMED_SKIN_IDS));
  });

  test("every skin is registered under its own id", () => {
    for (const id of SKIN_IDS) expect(SKINS[id].id).toBe(id);
  });
});

describe("pre-paint skin boot", () => {
  const html = read("../index.html");

  test("the boot script reads the same storage key the app writes", () => {
    expect(html).toContain(SKIN_STORAGE_KEY);
    expect(html).toContain("dataset.skin");
  });

  /** Runs the inline boot script with `stored` under the skin key, and returns `<html data-skin>`. */
  function bootWith(stored: string | null): string | undefined {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error("index.html has no inline boot script");
    const root = {
      classList: { toggle: () => {} },
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
    };
    const window = {
      localStorage: {
        getItem: (key: string) => (key === SKIN_STORAGE_KEY ? stored : null),
      },
    };
    new Function("window", "document", script)(window, {
      documentElement: root,
    });
    return root.dataset.skin;
  }

  test("the boot script paints the skin saved, and a renamed skin under its new id", () => {
    for (const id of skinned) expect(bootWith(id)).toBe(id);
    expect(bootWith(DEFAULT_SKIN)).toBeUndefined();
    expect(bootWith(null)).toBeUndefined();
    for (const [old, now] of Object.entries(RENAMED_SKIN_IDS)) {
      expect(bootWith(old)).toBe(now);
    }
  });
});

/*
 * Top-level rules of a stylesheet, with the selectors of rules nested in `@media` or `@supports`
 * flattened in, and the at-rules that hold no selectors (`@keyframes`, `@font-face`, `@theme`,
 * `@property`) left out.
 */
function selectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) {
        const head = text.slice(start, i).trim();
        const close = matching(text, i);
        if (/^@(media|supports|layer)\b/.test(head)) {
          found.push(...selectors(text.slice(i + 1, close)));
        } else if (!head.startsWith("@")) {
          found.push(head);
        }
        i = close;
        start = close + 1;
        continue;
      }
      depth++;
    } else if (text[i] === ";" && depth === 0) {
      start = i + 1;
    }
  }
  return found;
}

function matching(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return i;
  }
  throw new Error("Unbalanced braces");
}

function declaredTokens(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Set<string>();
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const heads = block[1].split(",").map((head) => head.trim());
    if (!heads.includes(selector)) continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:/g)) {
      tokens.add(token[1]);
    }
  }
  return tokens;
}

describe("skin stylesheets", () => {
  const index = read("../src/skins/skins.css");

  /*
   * Each skin has two stylesheets: skin.css, today's design, gated off under the new design
   * (`:not([data-redesign])`), and variant.css, the skin as a variant of the new design's frame,
   * under `[data-redesign][data-skin="<id>"]`. Neither may reach the other design.
   */
  const sheets = skinned.flatMap((id) => [
    [id, "skin.css", `[data-skin="${id}"]:not([data-redesign])`] as const,
    [id, "variant.css", `[data-redesign][data-skin="${id}"]`] as const,
  ]);

  test.each(sheets)("%s/%s is loaded", (id, file) => {
    expect(index).toContain(`./${id}/${file}`);
  });

  test.each(sheets)(
    "%s/%s styles nothing in another skin or in the other design",
    (id, file, scope) => {
      const css = read(`../src/skins/${id}/${file}`);
      for (const selector of selectors(css)) {
        // The formatter may break `:not([data-redesign])` over lines: read it as one.
        const flat = selector
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\s+/g, " ");
        for (const part of flat.split(",")) {
          // The variant's frame rules key on the frame's own mark of the skin.
          if (
            file === "variant.css" &&
            part.includes(`.redesign-shell[data-skin-variant="${id}"]`)
          )
            continue;
          expect(part).toContain(scope);
        }
      }
    },
  );

  test.each(sheets)(
    "%s/%s sets every light token for dark too",
    (id, file, scope) => {
      const css = read(`../src/skins/${id}/${file}`);
      const root =
        file === "skin.css"
          ? `:root[data-skin="${id}"]:not([data-redesign])`
          : `:root${scope}`;
      const light = declaredTokens(css, root);
      const dark = declaredTokens(css, `${root}.dark`);
      expect([...light].filter((token) => !dark.has(token))).toEqual([]);
    },
  );

  /*
   * A skin wears the scheme's colors and sets none of them (docs/design-system.md, "One system"):
   * one that set `--background` would draw its own page, and a customer's theme would stop at it.
   */
  test.each(sheets)("%s/%s sets none of the scheme's colors", (id, file) => {
    const css = read(`../src/skins/${id}/${file}`).replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const set = [...css.matchAll(/(?<![\w-])--([\w-]+)\s*:/g)]
      .map((match) => match[1] as string)
      .filter((name) => (TOKENS as string[]).includes(name));
    expect(set).toEqual([]);
  });

  // Corners all come from the app's one `--radius` (docs/design-system.md), so a skin takes it.
  test.each(sheets)("%s/%s sets no radius of its own", (id, file) => {
    const css = read(`../src/skins/${id}/${file}`).replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    expect(css.match(/--radius[\w-]*\s*:/g) ?? []).toEqual([]);
  });
});

/*
 * In the new design a skin is a variant of the new frame (skins/types.ts `SkinVariant`): every skin
 * but the default has one, so nobody with a skin saved gets today's frame, or a half-old look, under
 * the new design.
 */
describe("skins in the new design", () => {
  test.each(skinned)("%s is a variant of the new design's frame", (id) => {
    expect(SKINS[id].variant).toBeDefined();
  });
});

/*
 * Each state a skin draws is a fill of its own, in light and in dark, and a stronger one than the
 * state before it. In light the scheme's secondary and accent are one color, so a skin that
 * pointed its hover at one and its selected tab at the other drew them alike; in dark the accent is
 * brighter than the sidebar's tint, so a hovered row outshone the open one. Each step, from the
 * surface under it, is at least 1.04:1 from the one before (the scheme's own page and a card on it
 * are about 1.05:1 apart), and further from that surface.
 */
describe("skin states", () => {
  const STEP = 1.04;
  const LADDERS: Array<[string, string, string[]]> = [
    [
      "openfuse",
      "--openfuse-pill",
      ["--openfuse-hover", "--openfuse-selected", "--openfuse-pressed"],
    ],
    [
      "opendots",
      "--opendots-topbar",
      ["--opendots-tab-hover", "--opendots-tab"],
    ],
    [
      "opendots",
      "--opendots-sidebar",
      ["--opendots-hover", "--opendots-active"],
    ],
  ];

  for (const mode of ["light", "dark"] as const) {
    test.each(LADDERS)(
      `${mode}: %s draws each state on %s apart from, and stronger than, the one before`,
      (id, ground, states) => {
        const under = skinColor(id, mode, ground);
        const steps = [
          under,
          ...states.map((state) =>
            layered([skinColor(id, mode, state), under]),
          ),
        ];
        for (let i = 1; i < steps.length; i++) {
          const before = steps[i - 1] as Rgb;
          const step = steps[i] as Rgb;
          expect(contrast(before, step)).toBeGreaterThanOrEqual(STEP);
          expect(contrast(under, step)).toBeGreaterThan(
            contrast(under, before),
          );
        }
      },
    );
  }
});
