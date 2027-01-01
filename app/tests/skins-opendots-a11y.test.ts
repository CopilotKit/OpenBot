import { describe, expect, test } from "bun:test";
import { contrast } from "../../tokens/src/color";
import { declarations, layered, skinColor, skinCss } from "./skin-colors";

/**
 * The OpenDots skin's colours, as it draws them, and its motion, read from its own stylesheet.
 *
 * Every text colour the skin draws must meet WCAG AA (4.5:1) on the surface it sits on, and every
 * icon 3:1 (WCAG 1.4.11), in light and in dark. OpenDots' own greys did not: its "YOUR WORKSPACE"
 * label measured 2.7:1 and its page description 3.0:1. The skin now wears OpenBot's colours: each of
 * its roles reads the scheme (`--opendots-label: var(--muted-foreground)`), so the pairs below, the
 * ones the frame and its screens actually draw, are measured on the scheme's values
 * (./skin-colors.ts). A role pointed at another token later is measured where it is used.
 */

const css = skinCss("opendots");

const TEXT = 4.5;
const ICON = 3;

/**
 * [foreground, the surface it sits on, minimum, where it is drawn]. A surface is a role, or roles
 * laid one over the next; a translucent one on its own is laid over the sidebar, where it is drawn.
 */
const PAIRS: Array<[string, string | string[], number, string]> = [
  ["--foreground", "--background", TEXT, "page text"],
  ["--foreground", "--opendots-sidebar", TEXT, "product name"],
  ["--foreground", "--opendots-tab", TEXT, "computer pane tab"],
  ["--muted-foreground", "--background", TEXT, "muted text"],
  ["--muted-foreground", "--card", TEXT, "muted text on a card"],
  ["--muted-foreground", "--muted", TEXT, "muted text on muted"],
  ["--card-foreground", "--card", TEXT, "cards"],
  ["--popover-foreground", "--popover", TEXT, "menus"],
  ["--primary-foreground", "--primary", TEXT, "primary buttons"],
  ["--secondary-foreground", "--secondary", TEXT, "secondary buttons"],
  ["--accent-foreground", "--accent", TEXT, "hovered rows"],
  ["--destructive", "--background", TEXT, "errors"],
  ["--destructive", "--card", TEXT, "errors on a card"],
  ["--success", "--background", TEXT, "success text"],
  ["--sidebar-foreground", "--sidebar", TEXT, "Settings and Admin sidebars"],
  [
    "--sidebar-accent-foreground",
    "--sidebar-accent",
    TEXT,
    "their current row",
  ],
  ["--opendots-nav-ink", "--opendots-sidebar", TEXT, "conversation rows"],
  [
    "--opendots-nav-ink",
    "--opendots-hover",
    TEXT,
    "a hovered conversation row",
  ],
  ["--opendots-active-ink", "--opendots-active", TEXT, "the open conversation"],
  ["--opendots-dot-ink", "--opendots-sidebar", TEXT, "Bot and workspace rows"],
  [
    "--opendots-dot-ink",
    "--opendots-active",
    TEXT,
    "the current workspace row",
  ],
  ["--opendots-new-chat-ink", "--opendots-sidebar", TEXT, "New chat"],
  ["--opendots-label", "--opendots-sidebar", TEXT, "BOTS and RECENT CHATS"],
  ["--opendots-muted", "--opendots-sidebar", TEXT, "the signed-in name"],
  ["--opendots-muted", "--opendots-pane", TEXT, "Computer for"],
  ["--opendots-faint", "--opendots-sidebar", TEXT, "empty sidebar sections"],
  [
    "--opendots-tag-ink",
    "--opendots-sidebar",
    TEXT,
    "Bot name under a conversation",
  ],
  [
    "--opendots-tag-ink",
    ["--opendots-hover", "--opendots-sidebar"],
    TEXT,
    "Bot name under a hovered conversation",
  ],
  ["--opendots-crumb", "--opendots-topbar", TEXT, "breadcrumb"],
  ["--opendots-crumb-ink", "--opendots-topbar", TEXT, "current breadcrumb"],
  ["--opendots-pause-ink", "--opendots-topbar", TEXT, "Pause"],
  ["--opendots-eyebrow", "--background", TEXT, "YOUR WORKSPACE"],
  ["--opendots-note", "--background", TEXT, "page description"],
  ["--opendots-persona-ink", "--background", TEXT, "a Bot's role on its home"],
  ["--opendots-text-button", "--background", TEXT, "Edit Bot"],
  ["--opendots-avatar-ink", "--opendots-avatar", TEXT, "your initials"],
  ["--opendots-error-ink", "--opendots-sidebar", TEXT, "sidebar errors"],
  [
    "--opendots-user-bubble-ink",
    "--opendots-user-bubble",
    TEXT,
    "your messages",
  ],
  ["--opendots-assistant-ink", "--background", TEXT, "a Bot's messages"],
  ["--opendots-icon", "--opendots-sidebar", ICON, "sidebar icon buttons"],
  ["--opendots-icon", "--opendots-topbar", ICON, "the computer toggle"],
  ["--opendots-icon", "--opendots-pane", ICON, "closing the computer"],
  ["--opendots-rail-icon", "--opendots-rail", ICON, "rail icons"],
  ["--opendots-toggle-ink", "--opendots-topbar", ICON, "the sidebar toggle"],
  ["--opendots-menu-ink", "--opendots-topbar", ICON, "the phone menu button"],
  ["--opendots-accent", "--opendots-sidebar", ICON, "the unread dot"],
  [
    "--opendots-icon",
    ["--opendots-tab-hover", "--opendots-topbar"],
    ICON,
    "the closed computer toggle under the pointer",
  ],
];

/** A surface as it is drawn: its layers one over the next, a translucent one over the sidebar. */
function surface(mode: "light" | "dark", ground: string | string[]) {
  const layers = typeof ground === "string" ? [ground] : ground;
  const colors = layers.map((layer) => skinColor("opendots", mode, layer));
  const bottom = colors[colors.length - 1];
  if (bottom && bottom.alpha < 1)
    colors.push(skinColor("opendots", mode, "--opendots-sidebar"));
  return layered(colors);
}

/** What the row you are on sets for the text under its title. */
const current = declarations(
  css,
  // Today's design: the new design's OpenDots is a variant of its frame (opendots/variant.css).
  ':root[data-skin="opendots"]:not([data-redesign]) [aria-current="page"]',
);

describe("OpenDots colours meet WCAG AA", () => {
  for (const mode of ["light", "dark"] as const) {
    test.each(PAIRS)(
      `${mode}: %s on %p reaches %d:1 (%s)`,
      (foreground, ground, minimum) => {
        const under = surface(mode, ground);
        const ink = layered([skinColor("opendots", mode, foreground), under]);
        expect(contrast(ink, under)).toBeGreaterThanOrEqual(minimum);
      },
    );

    test(`${mode}: the Bot's name and a count on the row you are on reach 4.5:1`, () => {
      const value = current["--opendots-tag-ink"];
      expect(value).toBeDefined();
      const under = surface(mode, ["--opendots-active", "--opendots-sidebar"]);
      const ink = layered([
        skinColor("opendots", mode, value as string),
        under,
      ]);
      expect(contrast(ink, under)).toBeGreaterThanOrEqual(TEXT);
    });
  }
});

describe("OpenDots respects reduced motion", () => {
  const block = css.match(
    /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?\{[\s\S]*?\})\s*\}/,
  )?.[1];

  test("the frame's chrome and every popup it opens stop moving", () => {
    expect(block).toBeDefined();
    for (const target of [
      "[data-opendots-chrome]",
      "[data-opendots-chrome] *",
      '[data-slot="tooltip-content"]',
      '[data-slot="dropdown-menu-content"]',
      '[data-slot="context-menu-content"]',
      '[data-slot="select-content"]',
      '[data-slot="sheet-content"]',
      '[data-slot="sheet-overlay"]',
      '[data-slot="dialog-content"]',
      '[data-slot="dialog-overlay"]',
    ]) {
      // Today's design; the formatter may break a selector over lines, so read it as one.
      expect(block?.replace(/\s+/g, " ")).toContain(
        `:root[data-skin="opendots"]:not([data-redesign]) ${target}`,
      );
    }
    expect(block).toMatch(/animation:\s*none;/);
    expect(block).toMatch(/transition:\s*none;/);
  });
});

describe("OpenDots reaches OpenBot's pages only through their hooks", () => {
  /*
   * A selector that names one of OpenBot's Tailwind classes (`form.rounded-2xl`, `.sticky.top-0`)
   * breaks without a test failing the day that page is restyled. Pages publish `data-slot` hooks
   * for skins instead; the only class a selector here may name is the theme's own `.dark`.
   */
  test("no selector names a class other than .dark", () => {
    const classes = [...css.matchAll(/[^{}]+\{/g)]
      .map((match) => match[0].slice(0, -1).trim())
      .filter((head) => !head.startsWith("@") && !head.startsWith("--"))
      .flatMap((head) => head.match(/\.[a-zA-Z_][\w-]*/g) ?? [])
      .filter((name) => name !== ".dark");
    expect(classes).toEqual([]);
  });
});
