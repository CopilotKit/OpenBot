import { useEffect } from "react";

/*
 * WHETHER THE PERSON IS USING THE KEYBOARD: `data-input="keyboard"` on the page's root from a key
 * press until the next press of a pointer, and on nothing before either.
 *
 * A heading that takes focus as it lands (a side panel's title, for a screen reader) shows its focus
 * mark only for the keyboard. `:focus-visible` alone can't say that: Chromium and WebKit count a
 * script's focus as visible until the page has had a pointer press, so a panel opened from its
 * address (a reload, a link) drew the mark, and the same panel opened by a click didn't. This is how
 * React Aria's `useFocusVisible` decides it: the last input's kind, kept for the whole page, with no
 * input yet counted as not the keyboard.
 */

const ATTRIBUTE = "data-input";

// Keys that move or act; a modifier alone (Cmd to copy) doesn't make a keyboard user.
const MODIFIERS = new Set(["Meta", "Control", "Alt", "Shift"]);

function onKey(event: KeyboardEvent) {
  if (MODIFIERS.has(event.key) || event.metaKey || event.ctrlKey) return;
  document.documentElement.setAttribute(ATTRIBUTE, "keyboard");
}

function onPointer() {
  document.documentElement.removeAttribute(ATTRIBUTE);
}

function onTheKeyboard(): boolean {
  return document.documentElement.getAttribute(ATTRIBUTE) === "keyboard";
}

/*
 * FOCUS A SCRIPT MOVES ASKS FOR THE KEYBOARD'S MARK ONLY FOR THE KEYBOARD. A dialog's first control
 * (New Bot's Back), the link a list puts focus back on after Back, the toggle a closing rail returns
 * to: each is a script's `focus()`, and each engine guesses whether that focus is "visible". Opened
 * from an address, Chromium guessed yes and drew the ring round Back; after a tap, WebKit guessed yes
 * and Base UI's tooltip, which opens on `:focus-visible`, put "Subthreads" over the heading.
 *
 * The HTML standard's answer is `focus({ focusVisible })`, and WebKit's engineers advise passing it
 * rather than leaning on the guess (https://bugs.webkit.org/show_bug.cgi?id=278019). Every script's
 * focus passes through here, Base UI's dialogs, menus and tooltips included, so one place decides it
 * from the same last input `data-input` keeps. Focus still lands where it did, for a screen reader;
 * only the mark and the tooltip wait for the keyboard. A text field is left to the browser, which
 * marks it for every input, and a caller that says which it wants is left alone. An engine without
 * the option ignores it and guesses as before.
 */
const UNTYPED_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function typedInto(element: HTMLElement): boolean {
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLSelectElement) return false;
  return element instanceof HTMLInputElement
    ? !UNTYPED_INPUTS.has(element.type)
    : false;
}

let drawn = 0;
let ownFocus: HTMLElement["focus"] | null = null;

function askForTheMarkByInput() {
  drawn += 1;
  if (ownFocus) return;
  const own = HTMLElement.prototype.focus;
  ownFocus = own;
  HTMLElement.prototype.focus = function focus(
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    if ((options && "focusVisible" in options) || typedInto(this))
      return own.call(this, options);
    return own.call(this, {
      ...options,
      focusVisible: onTheKeyboard(),
    } as FocusOptions);
  };
}

function stopAsking() {
  drawn -= 1;
  if (drawn > 0 || !ownFocus) return;
  HTMLElement.prototype.focus = ownFocus;
  ownFocus = null;
}

/**
 * Keeps `data-input` on the page's root while the caller is drawn, and has every script's focus ask
 * for the keyboard's mark by it.
 */
export function useInputModality(): void {
  useEffect(() => {
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    askForTheMarkByInput();
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      stopAsking();
      onPointer();
    };
  }, []);
}
