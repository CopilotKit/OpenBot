/**
 * The new design's look: its surfaces, corners, type and glass, light and dark, and the roles a
 * Bot's finish paints (finishes.ts).
 *
 * THE DESIGN'S OWN VALUES, EXACTLY. Every value below is the design's measured one, never our nearest
 * token. `bun run tokens:generate` writes them into app/src/redesign.css, where they apply only under
 * `data-redesign` on the page (the `redesign` switch the server offers), so today's design is
 * untouched until the switch is on.
 *
 * WHAT THE SCHEME'S NAMES MEAN HERE. The new design keeps the scheme's names (scheme.ts) and gives
 * them its own values, so every screen built on them moves with it:
 * - `background` is the canvas, white in light; `card` is the inset tint content groups sit on
 *   (the text colour at 3.2% over the canvas), so in light a card is darker than the page, not lighter.
 * - `sidebar` is the first rail (the Bot rail); `rail` is the second (a Bot's subthreads).
 * - `accent` is a row's hover, the text colour seen through.
 * It adds what the scheme has no name for: `soft` (tertiary text), `rail`, and the glass.
 */
import type { Mode } from "./scheme";

/** A value for each mode. */
type Pair = Record<Mode, string>;

/**
 * The scheme's names, with the new design's values. A name left out keeps the scheme's value.
 * Translucent lines and hovers are the text colour seen through, as the design draws them.
 */
export const SURFACES: Record<string, Pair> = {
  background: { light: "#FFFFFF", dark: "#171719" },
  foreground: { light: "#101116", dark: "#F2F2F4" },
  // The inset tint: the text colour at 3.2% over the canvas in light, white at 4.4% in dark.
  card: {
    light: "color-mix(in srgb, #101116 3.2%, #FFFFFF)",
    dark: "color-mix(in srgb, white 4.4%, #171719)",
  },
  "card-foreground": { light: "#101116", dark: "#F2F2F4" },
  // Raised glass's opaque base: menus, pickers, popovers.
  popover: { light: "#FFFFFF", dark: "#242428" },
  "popover-foreground": { light: "#101116", dark: "#F2F2F4" },
  primary: { light: "#101116", dark: "#F2F2F4" },
  "primary-foreground": { light: "#FFFFFF", dark: "#171719" },
  "muted-foreground": { light: "#56585D", dark: "#B7B7BC" },
  accent: { light: "#1011160C", dark: "#FFFFFF0E" },
  "accent-foreground": { light: "#101116", dark: "#F2F2F4" },
  border: { light: "#1011161A", dark: "#F2F2F421" },
  input: { light: "#1011161A", dark: "#F2F2F421" },
  ring: { light: "#5E6AD2", dark: "#9DA5F9" },
  sidebar: { light: "#EFF0F3", dark: "#0B0B0E" },
  "sidebar-foreground": { light: "#101116", dark: "#F2F2F4" },
  "sidebar-border": { light: "#1011161A", dark: "#F2F2F421" },
  "sidebar-ring": { light: "#5E6AD2", dark: "#9DA5F9" },
};

/** What the scheme has no name for, light and dark. */
export const ADDED: Record<string, Pair> = {
  /** Tertiary text: times, counts, captions. */
  soft: { light: "#696B73", dark: "#A4A4A5" },
  /** The second rail: a Bot's subthreads. */
  rail: { light: "#F8F9FA", dark: "#111114" },
  /** A switch that is on. */
  enabled: { light: "#515DCE", dark: "#6976DB" },
  /** The design's hero colour: what a goal's progress strip fills with. One value in both modes. */
  hero: { light: "#DB6745", dark: "#DB6745" },
  /** Delete and other destructive actions in a menu or a row, and what went wrong in a field. */
  alert: { light: "oklch(0.477 0.143 44)", dark: "oklch(0.783 0.156 60.7)" },
  /** A settings page's filled Delete button, and a settings field's error. */
  "page-danger": { light: "#B22636", dark: "#FF98A4" },
  /**
   * A Bot's reply: the neutral bubble its words sit in, on the left (the design's `--inBubble`), the
   * text colour at 5.9% over the canvas in light and 6.7% in dark.
   */
  "reply-bubble": {
    light: "color-mix(in srgb, #101116 5.9%, #FFFFFF)",
    dark: "color-mix(in srgb, #F2F2F4 6.7%, #171719)",
  },
  /** The message box's solid face, and what it shows where glass isn't drawn. */
  "composer-face": { light: "#FFFFFF", dark: "#262626" },
  /** The request dock above the message box: its fill, the canvas with a little text colour in it. */
  "dock-fill": {
    light: "color-mix(in srgb, #FFFFFF 97%, #101116 3%)",
    dark: "color-mix(in srgb, #171719 94%, #F2F2F4 6%)",
  },
  /** The request dock's edge: the text colour at 11%, seen through. */
  "dock-edge": {
    light: "color-mix(in srgb, #101116 11%, transparent)",
    dark: "color-mix(in srgb, #F2F2F4 11%, transparent)",
  },
  /** Raised glass's opaque base (menus, side panel). */
  "glass-base": { light: "#FFFFFF", dark: "#242428" },
  /** The lit top edge of glass, drawn as an inset highlight. */
  "glass-light": { light: "#FFFFFFDE", dark: "#FFFFFF19" },
  /** Glass's fine edge. */
  "glass-edge": { light: "#2022370B", dark: "#FFFFFF08" },
  /**
   * How much of the transcript shows under the decision dock's glass: a mask's strength, 3% (black at
   * 3% alpha; a mask reads only alpha), so nothing is read through the dock even where the blur is
   * skipped. One value in both modes.
   */
  "glass-under-dock": { light: "#00000008", dark: "#00000008" },
  /** New Bot's face: white at 96.4% in light, #1D1D1F at 96% in dark, over its blur (the design's `--mkFace`). */
  "maker-face": { light: "#FFFFFFF6", dark: "#1D1D1FF5" },
  /** The message box's edge. */
  "draft-edge": { light: "#25273726", dark: "#FFFFFF19" },
  /** A floating tile's fill and rim. */
  "float-tint": {
    light: "color-mix(in srgb, #101116 1.75%, #FFFFFF)",
    dark: "color-mix(in srgb, white 3.1%, #171719)",
  },
  "float-rim": { light: "#FFFFFFD9", dark: "#FFFFFF08" },
  /** A settings page's chosen row: the text colour at 7.2%, seen through. */
  "page-active": {
    light: "color-mix(in srgb, #101116 7.2%, transparent)",
    dark: "color-mix(in srgb, #F2F2F4 7.2%, transparent)",
  },
  /** A settings page's pale fill (search field, tabs, soft buttons): the text colour at 4.1%. */
  "page-pale": {
    light: "color-mix(in srgb, #101116 4.1%, #FFFFFF)",
    dark: "color-mix(in srgb, #F2F2F4 4.1%, #171719)",
  },
  /** A settings page's line between rows: the text colour at 8.5%, seen through. */
  "page-line": {
    light: "color-mix(in srgb, #101116 8.5%, transparent)",
    dark: "color-mix(in srgb, #F2F2F4 8.5%, transparent)",
  },
  /** A field's edge on a settings page: the text colour at 18%, seen through. */
  "page-field": {
    light: "color-mix(in srgb, #101116 18%, transparent)",
    dark: "color-mix(in srgb, #F2F2F4 18%, transparent)",
  },
  /** A settings page's link and accent (the design's `--setAccent`). */
  "page-accent": { light: "#5155BE", dark: "#B9BEFF" },
  /** A meter's unlit part: the run gauge's unlit rays (the design's `--meterEmpty`). */
  "meter-empty": { light: "#1418361A", dark: "#D9DEFF29" },
  /** The glow under the run gauge's mark (the design's `.runGauge span`). One value in both modes. */
  "run-gauge-glow": { light: "#7644EA21", dark: "#7644EA21" },
  /**
   * Billing's hero (the design's `.billHero`), which borrows the violet and blue of the OpenBot mark:
   * a cyan bloom at the top right, a violet one at the bottom, over a wash from `-from` through
   * `-mid` to `-to`.
   */
  "bill-hero-cyan": { light: "#A7EDFB63", dark: "#3098BC37" },
  "bill-hero-violet": { light: "#D8C7FF86", dark: "#8A61DC36" },
  "bill-hero-from": { light: "#F3F5FF", dark: "#23232E" },
  "bill-hero-mid": { light: "#EBEFFF", dark: "#25283E" },
  "bill-hero-to": { light: "#EEF6FF", dark: "#232A3F" },
  /** Usage's day bars, top to foot (the design's `.dayColumn span`). One value in both modes. */
  "day-column": { light: "#9B97FC", dark: "#9B97FC" },
  "day-column-end": { light: "#686DD2", dark: "#686DD2" },
  /** The day picked or under the pointer. */
  "day-column-picked": { light: "#8D84FF", dark: "#8D84FF" },
  "day-column-picked-end": { light: "#5158D3", dark: "#5158D3" },
  /** End call: white words on the design's call red (the design's `#endCall`). One value in both modes. */
  "end-call": { light: "#BF3936", dark: "#BF3936" },
  /** A Bot's spend bar near its limit, from 85% (the design's spend meter). One value in both modes. */
  "near-limit": { light: "#D28D35", dark: "#D28D35" },
  /** A switch's thumb: the canvas, so in dark it is dark on the light track that is on. */
  "switch-thumb": { light: "#FFFFFF", dark: "#171719" },
  /** A switch's track when it is off: the muted text colour at 64% over the canvas. */
  "switch-off": {
    light: "color-mix(in srgb, #56585D 64%, #FFFFFF)",
    dark: "color-mix(in srgb, #B7B7BC 64%, #171719)",
  },
  /** The disc behind a person's initials (their own row on General): the focus colour at 18% over the canvas. */
  initials: {
    light: "color-mix(in srgb, #5E6AD2 18%, #FFFFFF)",
    dark: "color-mix(in srgb, #9DA5F9 18%, #171719)",
  },
  /** The fill behind a row's revealed swipe action (Pin, Archive): the text colour at 9% over the canvas. */
  sweep: {
    light: "color-mix(in srgb, #101116 9%, #FFFFFF)",
    dark: "color-mix(in srgb, #F2F2F4 9%, #171719)",
  },
  /**
   * The chosen place where no Bot's finish applies: Home or Inbox in the Bot rail, its icon's tile
   * when the rail shows orbs only. The focus colour at 10% over the rail. A row that belongs to a
   * Bot (a subthread, a request) takes the Bot's `bot-selected` instead.
   */
  chosen: {
    light: "color-mix(in srgb, #5E6AD2 10%, #EFF0F3)",
    dark: "color-mix(in srgb, #9DA5F9 10%, #0B0B0E)",
  },
  /** The same, when the rail shows names: the whole chosen row, Home, Inbox or Settings, at 16%. */
  "chosen-named": {
    light: "color-mix(in srgb, #5E6AD2 16%, #EFF0F3)",
    dark: "color-mix(in srgb, #9DA5F9 16%, #0B0B0E)",
  },
  /** What dims the page behind the side panel and the search menu. */
  backdrop: { light: "#0B0C132B", dark: "#0B0C132B" },
  /** How much raised glass saturates what is behind it. */
  saturation: { light: "130%", dark: "128%" },
};

/**
 * The parts drawn in the new design's look with the switch off too (their rules are
 * `:is(:root[data-redesign], <part>)`), and, for each token above that they read, which value it
 * takes there. With the switch off an added token is the scheme's stand-in (redesign-css.ts's
 * `:root`), so a colour written out that became a token would quietly change such a part.
 * - `keeps`: the design's own value, light and dark, as before it was a token (written on the part).
 * - `scheme`: the stand-in, on purpose, like the rest of today's screen around it.
 * Every added token such a part reads is in one list or the other
 * (app/tests/both-designs-tokens.test.ts).
 */
export const BOTH_DESIGNS: Record<
  string,
  { keeps: readonly string[]; scheme: readonly string[] }
> = {
  /** get_run_usage's and get_plan_price's chat cards (settings-tools/org-usage-cards.tsx). */
  "[data-org-card]": {
    // The day bars are the design's violet in either design, as the card was drawn before.
    keeps: [
      "day-column",
      "day-column-end",
      "day-column-picked",
      "day-column-picked-end",
    ],
    // The price's fill and the chart's rules are today's muted fill and border with the switch off.
    scheme: ["page-pale", "page-line"],
  },
};

/** Shadows, which the scheme keeps to Tailwind's scale. Only where something truly overlaps. */
export const SHADOWS: Record<string, Pair> = {
  /** Raised glass: menus, the side panel. */
  glaze: {
    light: "0 3px 8px -4px #0e15231c, 0 14px 38px -10px #10152626",
    dark: "0 3px 7px -3px #0004, 0 16px 40px -10px #0008",
  },
  /** The message box. */
  draft: {
    light: "0 2px 5px -3px #13162b18, 0 8px 25px -10px #13162b1a",
    dark: "0 2px 5px -3px #0002, 0 10px 26px -9px #0005",
  },
  /** A dialog. */
  dialog: { light: "0 14px 55px #0002", dark: "0 14px 55px #0002" },
  /** The side panel over the page. */
  desk: {
    light: "0 6px 18px -4px #0001, 0 26px 88px -10px #10101640",
    dark: "0 6px 18px -4px #0001, 0 26px 88px -10px #10101640",
  },
  /** The request dock, above the message box. */
  dock: { light: "0 -3px 14px -9px #0002", dark: "0 -3px 14px -9px #0002" },
  /** A reply's tools floating over its bubble in a narrow column, on the page's paper. */
  "reply-tools": { light: "0 4px 16px #0002", dark: "0 4px 16px #0002" },
  /** A reply's tools floating over its bubble to a finger, on frosted glass (the design's `.replyContext`). */
  "reply-tray": { light: "0 5px 18px #0002", dark: "0 5px 18px #0002" },
  /** A switch's thumb. A settings row's switch draws its thumb flat, with `shadow-none`. */
  thumb: { light: "0 1px 2px #0001", dark: "0 1px 2px #0001" },
  /**
   * The chosen tab's pill in a settings tab strip: Bot admin's and Bot settings' tabs (the design's
   * `.setTabs .setBtn[aria-pressed=true]`).
   */
  "set-tabs": {
    light: "0 1px 4px #0001, 0 0 1px #0001",
    dark: "0 1px 4px #0001, 0 0 1px #0001",
  },
  /** A call's captions, under the call (the design's `#callDetail`). */
  "call-detail": {
    light: "0 6px 22px -6px #14152030",
    dark: "0 6px 22px -6px #14152030",
  },
  /** Chat options and Subthread options (the design's `.popDesk`). */
  "pop-desk": {
    light: "0 9px 34px #0002, 0 2px 5px #0001",
    dark: "0 9px 34px #0002, 0 2px 5px #0001",
  },
  /** A skip link, when the keyboard reaches it (the design's `.skipTo` and `.skipNav`). */
  skip: { light: "0 2px 12px #0002", dark: "0 2px 12px #0002" },
};

/**
 * Corners. Rectilinear rows, ordinary action fills, menus and panels are 3px; the message box,
 * bubbles, the request dock and the pickers keep their own continuous curvature. Circles (orbs, Send,
 * avatars) are `rounded-full`.
 */
export const RADII = {
  /** Rows, buttons, menus, dialogs, tooltips, cards, toasts: every `rounded-sm` to `rounded-2xl`. */
  base: "3px",
  /** The message box in a conversation (26px on a phone). */
  composer: "28px",
  "composer-phone": "26px",
  /** The message box at Home (24px on a phone). */
  "composer-home": "25px",
  "composer-home-phone": "24px",
  /** Sent and received bubbles (22px on a phone). */
  bubble: "24px",
  "bubble-phone": "22px",
  /** The request dock's top corners (21px when its column is narrow). */
  dock: "24px",
  "dock-narrow": "21px",
  /** The Bot, model and approval pickers inside the message box. */
  pill: "18px",
  /** A switch's track. */
  switch: "20px",
} as const;

/**
 * The phone layout: a narrow window, or a short wide one (a phone on its side). Tailwind's `phone:`
 * variant (app/src/redesign.css), so every screen writes one name for both conditions.
 */
export const PHONE =
  "(max-width: 820px), (max-width: 950px) and (max-height: 500px)";

/** A touch screen, at any width: Tailwind's `touch:` variant. */
export const TOUCH = "(pointer: coarse)";

/**
 * Where a finger is the pointer or the window is a phone's: Tailwind's `tap:` variant. The design
 * gives its 44px targets here, so a touch tablet wider than a phone gets them too.
 */
export const TAP = "(max-width: 820px), (pointer: coarse)";

/**
 * Type. The design sets body text at 14px/1.42 with a slight negative tracking, chat at 15.5px
 * (15px when the conversation is narrow, 16px on a phone) and every input at 16px, on every device.
 */
export const TYPE = {
  body: "0.875rem",
  "body--line-height": "1.42",
  "body--letter-spacing": "-0.015em",
  conversation: "0.96875rem",
  // A reply set in the open transcript: 15.5/25.11 as measured.
  "conversation--line-height": "1.62",
  "conversation--letter-spacing": "-0.013em",
  // A reply or message in a bubble: 15.5/24.49 as measured.
  bubble: "0.96875rem",
  "bubble--line-height": "1.58",
  input: "1rem",
  "input--line-height": "1.5",
  // A page's heading (15px; 16px on a phone), and a Bot's name heading a phone's page.
  heading: "15px",
  "heading--line-height": "1.5",
  "heading--letter-spacing": "-0.028em",
  "heading-phone": "16px",
  "heading-phone--line-height": "1.3",
  "heading-phone--letter-spacing": "-0.02em",
  "bot-name-phone": "16px",
  "bot-name-phone--letter-spacing": "-0.022em",
  // The driver bar's label (13px when narrow; the Bot's name in it 12.5px).
  driver: "14px",
  "driver--line-height": "1.36",
  "driver--letter-spacing": "-0.013em",
  "driver-narrow": "13px",
  "driver-narrow--line-height": "1.36",
  "driver-narrow--letter-spacing": "-0.013em",
  "driver-name": "12.5px",
  "driver-name--line-height": "1.36",
  "driver-name--letter-spacing": "-0.013em",
  // A small action set as text: Take over, Review.
  action: "13px",
  "action--line-height": "1.25",
  "action--letter-spacing": "-0.012em",
  // The unread divider in a conversation, and a reply's scope line.
  divider: "12px",
  "divider--line-height": "17px",
  "divider--letter-spacing": "0.005em",
  scope: "12px",
  "scope--line-height": "21px",
} as const;

/**
 * Every text size the design sets in pixels, as a plain step named by its size: `text-13` is 13px,
 * `text-12.5` 12.5px. A step sets the size only; the line height and tracking come from where it
 * sits, or from `leading-*` and `tracking-*` beside it, as the design writes each one. Use a named
 * step above where one fits.
 */
export const SIZES = [
  6.25, 8, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.3, 12.5, 12.7, 12.8, 13, 13.5, 14,
  14.5, 15, 15.5, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32, 35, 40,
] as const;

/**
 * Every font weight the design uses. Inter is a variable face, so each is drawn exactly. A component
 * asks for one by its number (`font-[550]`); a number not listed here is no weight of the design's,
 * and app/tests/redesign-weights.test.ts refuses it under the new design's components.
 */
export const WEIGHTS = [
  400, 410, 415, 416, 420, 425, 430, 435, 440, 445, 450, 455, 460, 465, 470,
  475, 480, 485, 490, 495, 500, 505, 510, 515, 520, 525, 530, 535, 540, 545,
  550, 555, 560, 565, 570, 575, 580, 585, 590, 595, 600, 605, 610, 615, 620,
  625, 630, 640, 660, 690, 700,
] as const;

/**
 * The roles a Bot's finish paints, and the finish field each takes in a theme. A field a finish
 * leaves out (`onSelected`, `stroke`, `edge`) falls back as the design's does: the marker to the
 * badge, the stroke and edge to transparent. Set on the element a
 * finish applies to (`data-finish="ruby"`): the conversation for its Bot, each row and request for
 * the Bot it belongs to.
 */
export const FINISH_ROLES = {
  /** The Bot's identifying colour: unread dot, needs-you mark, caret, selection, focus glow. */
  bot: "badge",
  /** The Bot's fill. */
  "bot-accent": "accent",
  /** The selected row. */
  "bot-selected": "selected",
  /** The mark on a selected row: deeper where the badge would be too light. */
  "bot-marker": "onSelected",
  /** The sent bubble. */
  "bot-message": "message",
  /** An action fill (Allow once) and its ink and outline. */
  "bot-action": "textFill",
  "bot-action-ink": "arrow",
  "bot-stroke": "stroke",
  /** The outline that keeps Marble and Onyx from vanishing on a selected row or a bubble. */
  "bot-edge": "edge",
  /** The message box: Send empty (idle) and ready, quick replies, each with its ink and edge. */
  "bot-idle": "composer.idleFill",
  "bot-idle-ink": "composer.idleInk",
  "bot-ready": "composer.readyFill",
  "bot-ready-ink": "composer.readyInk",
  "bot-choice": "composer.choiceFill",
  "bot-choice-ink": "composer.choiceInk",
  "bot-choice-edge": "composer.choiceEdge",
} as const;

export type FinishRole = keyof typeof FINISH_ROLES;
