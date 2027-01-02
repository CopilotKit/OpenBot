import { useEffect, useRef, useSyncExternalStore } from "react";
import { pressedKey } from "./hotkeys";

/**
 * TYPING ANYWHERE IN A CONVERSATION WRITES IN ITS MESSAGE BOX.
 *
 * Asked for in #openbot-dogfooding (Jordan, December 2026): "If I've got a chat in focus, but not the
 * text input box, and start typing regular letters, it should just jump to the chat input and put
 * my letters there." ChatGPT does: a key that writes a character, pressed with the caret in nothing,
 * moves it to the composer with the character in it (OpenAI's community forum, "ChatGPT Composer Not
 * Automatically Focusing When Typing", where OpenAI support confirmed it in Chrome on 7 November
 * 2026). Discord does the same with its message box. VueUse's `onStartTyping` is the same rule as a
 * library: nothing editable focused, a key that writes, and no Ctrl, Alt or Meta.
 *
 * THE FIRST KEY IS NEVER LOST. That forum thread is about Brave, where focus went to the
 * conversation's own region and the letter went nowhere; its fix puts the letter in itself. So does
 * this: the keydown is cancelled, the box takes the caret, and the letter is written there with
 * `insertText`, the way a keystroke writes it (an `input` event the box reads, and Undo takes it
 * back as it does typing).
 * Moving focus in a keydown and letting the browser deliver the letter is up to each engine.
 *
 * WHAT IS NEVER TAKEN, because it means something else where it was pressed:
 * - a key held with Cmd, Ctrl or Alt: a shortcut (⌘K, ⌘C), or Option's own letters on a Mac;
 * - a key that writes no character: Tab, Enter, Escape, the arrows, Backspace, F-keys;
 * - Space, which scrolls the page or presses the button that has the focus;
 * - a key while an input method composes a character (Japanese, Chinese, Korean): it is the
 *   input method's, and a page that cancels it breaks the word;
 * - a key pressed in anything editable, or in a menu, a list or a grid that has the focus, which
 *   finds its own items by their first letters;
 * - a key while a dialog, a menu, a popover or the command palette is open over the page. Not a
 *   toast: it sits over a corner of the page, which stays the person's to work in;
 * - a key something else on the page already took (`defaultPrevented`): a Bot's live screen, for
 *   one, takes every key while a person drives it.
 * Shift and a letter is a capital, and it is taken. So no app shortcut is Shift and a letter
 * (`hotkeys.ts`).
 */

/** What a box that takes the page's typing does with a character: false when it can't take it now. */
type Take = (character: string) => boolean;

/**
 * What a box does with words quoted from the conversation (Quote reply): puts them at the end of
 * what is written, as a quote, with the caret after them. False when it can't take them now.
 */
type Quote = (text: string) => boolean;

/**
 * What a box does when a file is asked for from outside it (the Files panel's "Attach a file", a
 * preview's "Attach again"): opens its own file picker. False when it can't take a file now.
 */
type Attach = () => boolean;

/** A Bot a box can be asked to mention: its id, and the name its chip shows. */
export type MentionedBot = { id: string; name: string };

/**
 * What a box does when a Bot is mentioned from outside it (a subthread's Participants, "Mention in
 * this subthread"): puts the Bot's chip at the end of what is written, then a space, with the caret
 * after it, as picking it from the box's own @ list does. False when it can't take it now.
 */
type Mention = (bot: MentionedBot) => boolean;

type Box = { take: Take; quote?: Quote; attach?: Attach; mention?: Mention };

/**
 * The boxes that take the page's typing, the newest last. One takes it: the newest, which is the box
 * of the screen the person opened last. A screen has one, but a box that goes and the one that takes
 * its place are both there for a moment.
 *
 * A box is only here while the person can write in it: a locked box (a subthread a Bot drives, a
 * conversation they can only read, a box behind a recording) is not, so a reply offers no Quote reply
 * there.
 */
const boxes: Box[] = [];
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Elements a keystroke belongs to: editable, or one that finds its own items by typing. */
const OWNS_KEYS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="menu"], [role="menubar"], [role="listbox"], [role="tree"], [role="treegrid"], [role="grid"], [role="slider"], [role="spinbutton"]';

/**
 * What opens over the page: Base UI's dialogs, sheets, alerts, menus and popovers say they are these.
 * So do its toasts, with `aria-modal="false"`: a layer that says the page under it is still in use
 * takes no keys from it. Base UI's modal dialogs leave `aria-modal` out, so only a plain "false" counts.
 */
const OPEN_OVER_PAGE =
  ':is([role="dialog"], [role="alertdialog"]):not([aria-modal="false"]), [role="menu"], [aria-modal="true"]';

/**
 * The character a keydown would write where the caret is, or null when it would write none, or
 * means something else.
 */
export function typedCharacter(event: KeyboardEvent): string | null {
  if (event.defaultPrevented) return null;
  // `keyCode` 229 is a key the input method has: WebKit sends some of them unmarked.
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = pressedKey(event);
  // One character, an emoji's two halves included; "Tab", "Enter" and "Dead" are names, not text.
  if (key === null || [...key].length !== 1) return null;
  if (key === " ") return null;
  // A control character writes nothing.
  if (/\p{Cc}/u.test(key)) return null;
  return key;
}

/** Whether a keystroke pressed here belongs to where it was pressed, not to the message box. */
function ownedWhereItWasPressed(event: KeyboardEvent): boolean {
  const places = [event.target, document.activeElement];
  for (const place of places) {
    if (!(place instanceof Element)) continue;
    if (place instanceof HTMLElement && place.isContentEditable) return true;
    if (place.closest(OWNS_KEYS)) return true;
  }
  return false;
}

/** Whether a dialog, a menu, a popover or the command palette is open over the page. */
function somethingOpenOverPage(): boolean {
  for (const element of document.querySelectorAll(OPEN_OVER_PAGE)) {
    if (!(element instanceof HTMLElement)) continue;
    // On its way out (Base UI's `data-closed`, Radix's `data-state`), or kept in the page unseen.
    if (
      element.closest('[data-closed], [data-state="closed"], [hidden], [inert]')
    )
      continue;
    if (element.getClientRects().length > 0) return true;
  }
  return false;
}

function onKeyDown(event: KeyboardEvent) {
  const take = boxes.at(-1)?.take;
  if (!take) return;
  const character = typedCharacter(event);
  if (character === null) return;
  if (ownedWhereItWasPressed(event) || somethingOpenOverPage()) return;
  if (take(character)) event.preventDefault();
}

/**
 * Makes this box the one the page's typing goes to while `enabled`. `take` focuses the box, puts the
 * character in at its caret, and says whether it did; it is called inside the keydown, so the box is
 * focused before the key is let go.
 */
export function useTypeToFocus(
  enabled: boolean,
  take: Take,
  quote?: Quote,
  attach?: Attach,
  mention?: Mention,
) {
  const takeRef = useRef(take);
  takeRef.current = take;
  const quoteRef = useRef(quote);
  quoteRef.current = quote;
  const attachRef = useRef(attach);
  attachRef.current = attach;
  const mentionRef = useRef(mention);
  mentionRef.current = mention;
  const quotes = quote !== undefined;
  const attaches = attach !== undefined;
  const mentions = mention !== undefined;
  useEffect(() => {
    if (!enabled) return;
    const box: Box = {
      take: (character) => takeRef.current(character),
      ...(quotes
        ? { quote: (text: string) => quoteRef.current?.(text) ?? false }
        : {}),
      ...(attaches ? { attach: () => attachRef.current?.() ?? false } : {}),
      ...(mentions
        ? {
            mention: (bot: MentionedBot) => mentionRef.current?.(bot) ?? false,
          }
        : {}),
    };
    boxes.push(box);
    changed();
    // Bubbling, on the window: whatever had the key first, the page's own controls, has had it.
    if (boxes.length === 1) window.addEventListener("keydown", onKeyDown);
    return () => {
      boxes.splice(boxes.indexOf(box), 1);
      changed();
      if (boxes.length === 0) window.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled, quotes, attaches, mentions]);
}

/**
 * "Mention in this subthread" from outside the message box: the Bot's chip goes at the end of the box
 * the page's typing goes to, as picking it from its @ list puts it. False when there is no box, or it
 * takes no mention now (a subthread its Bot drives has no box to write in).
 */
export function mentionInMessageBox(bot: MentionedBot): boolean {
  return boxes.at(-1)?.mention?.(bot) ?? false;
}

function canMention() {
  return boxes.at(-1)?.mention !== undefined;
}

/**
 * Whether there is a message box the person can write in to mention a Bot in: what decides whether a
 * subthread's Participants offer "Mention in this subthread" and "Mention a Bot", or Take over (the
 * design's `canCompose`). No box, or a locked one (see `boxes`), and neither is offered.
 */
export function useMessageBoxTakesMentions(): boolean {
  return useSyncExternalStore(subscribe, canMention, () => false);
}

/**
 * "Attach a file" from outside the message box: opens the file picker of the box the page's typing
 * goes to, as its own + does. False when there is no box, or it takes no files now.
 */
export function attachInMessageBox(): boolean {
  return boxes.at(-1)?.attach?.() ?? false;
}

function canAttach() {
  return boxes.at(-1)?.attach !== undefined;
}

/** Whether there is a message box that takes a file now: what shows "Attach a file" and "Attach again". */
export function useMessageBoxTakesFiles(): boolean {
  return useSyncExternalStore(subscribe, canAttach, () => false);
}

/**
 * Hands `character` to the message box the page's typing goes to, as a key pressed outside it would:
 * the box takes the caret and writes it. For a control that starts something in the box, as "Work
 * with another Bot" starts an `@`. False when there is no box, or it can't take it now.
 */
export function writeInMessageBox(character: string): boolean {
  return boxes.at(-1)?.take(character) ?? false;
}

/**
 * Words from the conversation as a quote to put in a message box, as the design quotes a reply: its
 * first line, marked `> ` as Markdown quotes it, then a blank line for the person's answer. Only the
 * first line: the quote says which reply the person is answering, and the rest of it is still in the
 * conversation above.
 */
export function quoted(text: string): string {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  return `> ${first.trim()}\n\n`;
}

/**
 * Quote reply: hands `text` to the message box the page's typing goes to, which puts it at the end
 * of the draft as a quote (`quoted`) with the caret after it. False when there is no box the person
 * can write in.
 */
export function quoteInMessageBox(text: string): boolean {
  return boxes.at(-1)?.quote?.(quoted(text)) ?? false;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function canQuote() {
  return boxes.at(-1)?.quote !== undefined;
}

/**
 * Whether there is a message box the person can write in to quote into: what shows Quote reply. No
 * box, or a locked one (see `boxes`), and it isn't offered.
 */
export function useMessageBoxTakesQuotes(): boolean {
  return useSyncExternalStore(subscribe, canQuote, () => false);
}

/**
 * Writes `character` at the caret of the focused editable element, as a keystroke writes it: an
 * `input` event the element reads, which Undo takes back. False where the browser wouldn't.
 */
export function writeAtCaret(character: string): boolean {
  try {
    // `insertText` is the one way a page writes as typing does; every engine still has it.
    return document.execCommand("insertText", false, character);
  } catch {
    return false;
  }
}
