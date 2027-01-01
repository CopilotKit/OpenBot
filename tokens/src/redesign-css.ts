import { hexToRgb, rgbToOklch } from "./color";
import { FINISHES, type FinishPaint } from "./finishes";
import {
  ADDED,
  BOTH_DESIGNS,
  FINISH_ROLES,
  PHONE,
  RADII,
  SHADOWS,
  SIZES,
  SURFACES,
  TAP,
  TOUCH,
  TYPE,
} from "./redesign";
import type { Mode } from "./scheme";

/*
 * app/src/redesign.css, written whole from redesign.ts and finishes.ts.
 *
 * WHERE IT APPLIES. Only under `data-redesign` on <html> (the server's `redesign` switch), in every
 * skin: a skin is a variant of the new design's frame, drawn from these tokens, and keeps its
 * identity through its layout, type and shapes, never its own colors. The selectors are
 * `:root:where(...)` and `.dark:where(...)`, the same weight as theme.css's `:root` and `.dark`, so
 * this file wins over theme.css by coming after it, and a customer's theme and the skins, which come
 * after this file, still win over it.
 *
 * FINISH ROLES. `--bot` and the rest are set on any element marked `data-finish="<name>"`, light and
 * dark. Outside a finish (Home, Inbox) they fall back to the scheme's own tokens, so a component that
 * reads them draws something sensible anywhere.
 */

const ON = ":root:where([data-redesign])";
const ON_DARK = ".dark:where([data-redesign])";

/** A finish's value for a role: a dotted path into its paint, with the design's own fallbacks. */
function roleValue(paint: FinishPaint, field: string): string {
  if (field === "onSelected") return paint.onSelected ?? paint.badge;
  if (field === "stroke") return paint.stroke ?? "transparent";
  if (field === "edge") return paint.edge ?? "transparent";
  const [head, tail] = field.split(".") as [keyof FinishPaint, string?];
  const value = paint[head];
  if (tail) return (value as unknown as Record<string, string>)[tail] as string;
  return value as string;
}

/**
 * A quick reply under the pointer: the badge at 25% over the message box's face in light, 30% in
 * dark, as the design mixes it.
 */
const CHOICE_HOVER: Record<Mode, string> = { light: "25%", dark: "30%" };

/**
 * The Bot's colour as small text (a row's flag, the driver bar's Review): its badge with the OKLCH
 * lightness held at most 0.455 in light and at least 0.79 in dark, hue and chroma kept, as the design
 * clamps it. Worked out here rather than with `oklch(from …)` in the page, so every browser draws it.
 */
export function signalText(badge: string, mode: Mode): string {
  const { l, c, h } = rgbToOklch(hexToRgb(badge));
  const clamped = mode === "light" ? Math.min(l, 0.455) : Math.max(l, 0.79);
  const round = (value: number, places: number) =>
    Number(value.toFixed(places)).toString();
  return `oklch(${round(clamped, 4)} ${round(c, 4)} ${round(h, 2)})`;
}

function finishLines(paint: FinishPaint, mode: Mode, indent: string) {
  return [
    ...Object.entries(FINISH_ROLES).map(
      ([role, field]) => `${indent}--${role}: ${roleValue(paint, field)};`,
    ),
    `${indent}--bot-choice-hover: color-mix(in srgb, ${paint.badge} ${CHOICE_HOVER[mode]}, ${ADDED["composer-face"]?.[mode]});`,
    `${indent}--bot-signal: ${signalText(paint.badge, mode)};`,
  ];
}

function pairs(source: Record<string, Record<Mode, string>>, mode: Mode) {
  return Object.entries(source).map(
    ([name, value]) => `  --${name}: ${value[mode]};`,
  );
}

/**
 * With the switch off, a part drawn in the new design's look either way keeps the design's own value
 * of each token it `keeps` (redesign.ts, BOTH_DESIGNS), in place of the scheme's stand-in. Dark is
 * written only where it differs from light.
 */
function bothDesigns(dark: (selector: string) => string) {
  return Object.entries(BOTH_DESIGNS).flatMap(([part, { keeps }]) => {
    const selector = `:root:not([data-redesign]) ${part}`;
    const value = (name: string, mode: Mode) => {
      const pair = ADDED[name];
      if (!pair)
        throw new Error(`${part} keeps ${name}, which isn't an added token`);
      return pair[mode];
    };
    const darker = keeps.filter(
      (name) => value(name, "dark") !== value(name, "light"),
    );
    return [
      `${selector} {`,
      ...keeps.map((name) => `  --${name}: ${value(name, "light")};`),
      "}",
      ...(darker.length
        ? [
            `${dark(selector)} {`,
            ...darker.map((name) => `  --${name}: ${value(name, "dark")};`),
            "}",
          ]
        : []),
    ];
  });
}

export function redesignStylesheet() {
  const dark = (selector: string) =>
    `${selector}:is(.dark *, [data-color-scheme="dark"], [data-color-scheme="dark"] *):not([data-color-scheme="light"], [data-color-scheme="light"] *)`;
  const finishes = FINISHES.flatMap((finish) => {
    const selector = `${ON} [data-finish="${finish.name}"], ${ON}[data-finish="${finish.name}"]`;
    const darkSelector = `${dark(`${ON} [data-finish="${finish.name}"]`)}, ${ON_DARK}[data-finish="${finish.name}"]`;
    return [
      `${selector} {`,
      ...finishLines(finish.light, "light", "  "),
      "}",
      `${darkSelector} {`,
      ...finishLines(finish.dark, "dark", "  "),
      "}",
    ];
  });

  return `/* Written by \`bun run tokens:generate\` from tokens/src/redesign.ts and tokens/src/finishes.ts. Don't edit it: change those. */

/*
 * First, and so beneath what follows at the same weight: outside a finish, and outside the new
 * design, a finish's roles are the scheme's own tokens (the focus indigo for the Bot's colour, which
 * Home and Inbox are drawn in, today's selected row, the main action's fill), and the glass is solid.
 */
:root {
  --bot: var(--ring);
  --bot-accent: var(--ring);
  --bot-selected: var(--sidebar-accent);
  --bot-marker: var(--ring);
  --bot-message: var(--muted);
  --bot-action: var(--primary);
  --bot-action-ink: var(--primary-foreground);
  --bot-stroke: transparent;
  --bot-edge: transparent;
  --bot-idle: var(--muted);
  --bot-idle-ink: var(--muted-foreground);
  --bot-ready: var(--primary);
  --bot-ready-ink: var(--primary-foreground);
  --bot-choice: var(--secondary);
  --bot-choice-ink: var(--secondary-foreground);
  --bot-choice-edge: var(--border);
  --bot-choice-hover: var(--muted);
  --bot-signal: var(--ring);
  --soft: var(--muted-foreground);
  --rail: var(--sidebar);
  --enabled: var(--primary);
  --hero: var(--primary);
  --alert: var(--destructive);
  --page-danger: var(--destructive);
  --reply-bubble: var(--muted);
  --composer-face: var(--card);
  --dock-fill: var(--card);
  --dock-edge: var(--border);
  --glass-base: var(--popover);
  --glass-light: transparent;
  --glass-edge: var(--border);
  --glass-under-dock: black;
  --maker-face: var(--popover);
  --draft-edge: var(--border);
  --float-tint: var(--card);
  --float-rim: transparent;
  --page-active: var(--accent);
  --page-pale: var(--muted);
  --page-line: var(--border);
  --page-field: var(--input);
  --page-accent: var(--primary);
  --meter-empty: var(--muted);
  --run-gauge-glow: transparent;
  --bill-hero-cyan: transparent;
  --bill-hero-violet: transparent;
  --bill-hero-from: var(--card);
  --bill-hero-mid: var(--card);
  --bill-hero-to: var(--card);
  --day-column: var(--primary);
  --day-column-end: var(--primary);
  --day-column-picked: var(--primary);
  --day-column-picked-end: var(--primary);
  --near-limit: var(--warning);
  --end-call: var(--destructive);
  --switch-thumb: var(--background);
  --switch-off: color-mix(in srgb, var(--muted-foreground) 64%, var(--background));
  --initials: color-mix(in srgb, var(--ring) 18%, var(--background));
  --sweep: var(--muted);
  --chosen: var(--sidebar-accent);
  --chosen-named: var(--sidebar-accent);
  --backdrop: color-mix(in srgb, black 50%, transparent);
  --saturation: 100%;
${pairs(SHADOWS, "light")
  .map((line) => line.replace("  --", "  --elevation-"))
  .join("\n")}
}

/*
 * With the switch off, the parts drawn in the new design's look either way keep the design's own
 * value of the tokens they keep (redesign.ts, BOTH_DESIGNS), as they were drawn before those were
 * tokens.
 */
${bothDesigns(dark).join("\n")}

/*
 * The new design's surfaces, glass and shadows, under \`data-redesign\`, in every skin
 * (tokens/src/redesign-css.ts says why the selectors are written this way).
 */
${ON} {
${pairs(SURFACES, "light").join("\n")}
${pairs(ADDED, "light").join("\n")}
${pairs(SHADOWS, "light")
  .map((line) => line.replace("  --", "  --elevation-"))
  .join("\n")}
  /* Every rectilinear corner is 3px: rows, action fills, menus, panels (theme.css's scales). */
  --radius: ${RADII.base};
  --radius-sm-scale: 1;
  --radius-md-scale: 1;
  --radius-xl-scale: 1;
  --radius-2xl-scale: 1;
  --radius-3xl-scale: 1;
  --radius-4xl-scale: 1;
}

${ON_DARK} {
${pairs(SURFACES, "dark").join("\n")}
${pairs(ADDED, "dark").join("\n")}
${pairs(SHADOWS, "dark")
  .map((line) => line.replace("  --", "  --elevation-"))
  .join("\n")}
}

/* The body's type: 14px/1.42, tracked in slightly, as the design sets it. */
${ON} body {
  font-size: var(--text-body);
  line-height: var(--text-body--line-height);
  letter-spacing: var(--text-body--letter-spacing);
  -webkit-font-smoothing: antialiased;
}

/* The phone layout, one name for both of its conditions: \`phone:rounded-composer-phone\`. */
@custom-variant phone {
  @media ${PHONE} {
    @slot;
  }
}

/* A touch screen at any width: \`touch:\`. A finger or a phone's window, where targets are 44px: \`tap:\`. */
@custom-variant touch {
  @media ${TOUCH} {
    @slot;
  }
}
@custom-variant tap {
  @media ${TAP} {
    @slot;
  }
}

/* Selected text is the Bot's colour at 25% over the canvas, in its finish (the focus indigo outside one). */
${ON} ::selection {
  background: color-mix(in srgb, var(--bot) 25%, var(--background));
  color: var(--foreground);
}

/* The 16 finishes. */
${finishes.join("\n")}

@theme inline {
${[...Object.keys(FINISH_ROLES), "bot-choice-hover", "bot-signal"]
  .map((role) => `  --color-${role}: var(--${role});`)
  .join("\n")}
${Object.keys(ADDED)
  .filter((name) => name !== "saturation")
  .map((name) => `  --color-${name}: var(--${name});`)
  .join("\n")}
${Object.keys(SHADOWS)
  .map((name) => `  --shadow-${name}: var(--elevation-${name});`)
  .join("\n")}
}

@theme {
${Object.entries(RADII)
  .filter(([name]) => name !== "base")
  .map(([name, value]) => `  --radius-${name}: ${value};`)
  .join("\n")}
${Object.entries(TYPE)
  .map(([name, value]) => `  --text-${name}: ${value};`)
  .join("\n")}
${SIZES.map((size) => `  --text-${String(size).replace(".", "\\.")}: ${size}px;`).join("\n")}
}
`;
}
