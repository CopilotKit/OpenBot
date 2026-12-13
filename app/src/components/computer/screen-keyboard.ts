/**
 * THE PHONE'S KEYBOARD ON A BOT'S LIVE SCREEN.
 *
 * The live screen is a picture (a canvas), and a phone raises its keyboard only for a real text field that takes the
 * focus inside the tap itself: iOS refuses one focused a moment later, after an answer from the computer. So a phone
 * could drive the Bot's browser and never type into it (Atai, OpenBot Cloud 1.2.14 on an iPhone, signing in to
 * LinkedIn: "no way to type or to paste on mobile web").
 *
 * What remote screens that work on phones do, and this follows: a hidden text field takes the keyboard, and what is
 * typed into it is sent on. noVNC focuses a hidden input (`noVNC_keyboardinput`) and works out what was typed by
 * comparing its value before and after each `input` event, because a phone's keyboard reports most keys as
 * "Unidentified"; Guacamole's "Text input" mode types through a hidden textarea the same way. Neither knows where the
 * remote fields are, so they leave the keyboard to a button. This one is told (`fields`, from the computer): which
 * parts of the page take text and which one has the focus, so a tap on a field raises the keyboard in the tap, a tap
 * anywhere else does not, and the keyboard goes when the page's focus leaves its field.
 *
 * Where the computer can't see (inside another site's frame, or on a computer that doesn't send `fields`) a tap is a
 * plain click and the keyboard comes from a Keyboard button, as on noVNC, Microsoft's Remote Desktop and Chrome Remote
 * Desktop. Raising it there on every tap, as this did at first, put a keyboard field over a captcha in another site's
 * frame, and every tap after landed on that field instead of the captcha (Atai, 12 Dec 2026).
 */

/** A box on the Bot's page, in the page's own pixels: what a mouse message's x and y are measured in. */
export type PageBox = { x: number; y: number; width: number; height: number };

/** The kind of field that has the focus, so the phone shows the keyboard for it. */
export type FieldKind =
  | "text"
  | "password"
  | "email"
  | "url"
  | "tel"
  | "search"
  | "number"
  | "multiline"
  /** A frame from another site, whose fields the computer can't read: the focus is somewhere inside it. */
  | "frame";

/** What the computer said about the page's text fields (`fields` in the public spec). */
export type PageFields = {
  /** The field with the focus, or null when the focus is on nothing that takes text. */
  focused: (PageBox & { kind: FieldKind | "other" }) | null;
  /** Every field on the page that takes text, where it is now. */
  editable: PageBox[];
};

const KINDS = new Set<string>([
  "text",
  "password",
  "email",
  "url",
  "tel",
  "search",
  "number",
  "multiline",
  "frame",
]);

/** The most boxes taken from one message: the computer sends at most 100. */
const MOST_BOXES = 200;

function boxOf(value: unknown): PageBox | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  for (const n of [x, y, width, height])
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
  if ((width as number) <= 0 || (height as number) <= 0) return null;
  return {
    x: x as number,
    y: y as number,
    width: width as number,
    height: height as number,
  };
}

/** The computer's `fields` message, or null for one that is not. A kind this app doesn't know is "other". */
export function readFields(message: unknown): PageFields | null {
  if (typeof message !== "object" || message === null) return null;
  const said = message as {
    type?: unknown;
    focused?: unknown;
    editable?: unknown;
  };
  if (said.type !== "fields") return null;
  const box = said.focused === null ? null : boxOf(said.focused);
  const kind = (said.focused as { kind?: unknown } | null)?.kind;
  return {
    focused: box
      ? {
          ...box,
          kind:
            typeof kind === "string" && KINDS.has(kind)
              ? (kind as FieldKind)
              : "other",
        }
      : null,
    editable: Array.isArray(said.editable)
      ? said.editable
          .slice(0, MOST_BOXES)
          .map(boxOf)
          .filter((found): found is PageBox => found !== null)
      : [],
  };
}

/** How far outside a field a fingertip still counts as on it, in the page's pixels. */
const FINGER_SLOP = 6;

/**
 * The field a tap at `point` on the Bot's page lands on, or null when it lands on none that takes text.
 *
 * Never another site's frame, though the focus may be in one (`frame`): the computer can't see what is in it, and a
 * captcha's box is as likely as a field. A tap there is the frame's, and the keyboard comes from the Keyboard button.
 */
export function fieldAt(
  fields: PageFields,
  point: { x: number; y: number },
): PageBox | null {
  const boxes =
    fields.focused && fields.focused.kind !== "frame"
      ? [fields.focused, ...fields.editable]
      : fields.editable;
  return (
    boxes.find(
      (box) =>
        point.x >= box.x - FINGER_SLOP &&
        point.x <= box.x + box.width + FINGER_SLOP &&
        point.y >= box.y - FINGER_SLOP &&
        point.y <= box.y + box.height + FINGER_SLOP,
    ) ?? null
  );
}

/**
 * What the keyboard field starts holding: something for Backspace to delete. A phone's keyboard sends no Backspace for
 * an empty field (Android's does not, and iOS's repeats nothing), so an empty field could never delete a character
 * on the Bot's page. noVNC fills its keyboard input with underscores for the same reason.
 */
export const KEYBOARD_FILL = "_".repeat(32);

/** Past this the field is filled afresh, so it never grows without end. */
export const KEYBOARD_MOST = 256;

/**
 * What changed in the keyboard field, as the Bot's page should receive it: how many characters went (Backspace that
 * many times), then the text that came.
 *
 * Read from the field's value before and after, as noVNC does, rather than from the keys: a phone's keyboard reports
 * most keys as "Unidentified" (key code 229), and a word it corrects or a suggestion it takes arrives as text with no
 * key at all. A value that no longer holds any of the fill was replaced whole (a password the phone filled in): only
 * the new text is sent, never Backspaces for the fill, which the Bot's page never had.
 */
export function typedSince(
  before: string,
  after: string,
): { deleted: number; inserted: string } {
  if (before.startsWith(KEYBOARD_FILL) && after && !after.startsWith("_"))
    return { deleted: 0, inserted: after };
  const was = [...before];
  const now = [...after];
  let same = 0;
  while (same < was.length && same < now.length && was[same] === now[same])
    same += 1;
  return {
    deleted: was.length - same,
    inserted: now.slice(same).join(""),
  };
}

/** The attributes that show the phone's keyboard for a field of this kind. */
export function keyboardFor(kind: FieldKind | "other" | null): {
  inputMode: "text" | "email" | "url" | "tel" | "search" | "decimal";
  enterKeyHint: "go" | "next" | "search" | "enter";
} {
  switch (kind) {
    case "email":
      return { inputMode: "email", enterKeyHint: "next" };
    case "url":
      return { inputMode: "url", enterKeyHint: "go" };
    case "tel":
      return { inputMode: "tel", enterKeyHint: "next" };
    case "number":
      return { inputMode: "decimal", enterKeyHint: "next" };
    case "search":
      return { inputMode: "search", enterKeyHint: "search" };
    case "password":
      return { inputMode: "text", enterKeyHint: "go" };
    case "multiline":
      return { inputMode: "text", enterKeyHint: "enter" };
    default:
      return { inputMode: "text", enterKeyHint: "next" };
  }
}

/** The keys a phone's keyboard (or one attached to it) sends on, and their Windows key codes. */
export const KEYBOARD_KEYS: Readonly<Record<string, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

/** Whether this device has a touch screen, so the screen asks where the page's fields are. */
export function touchDevice(): boolean {
  if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0)
    return true;
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(any-pointer: coarse)").matches === true
  );
}
