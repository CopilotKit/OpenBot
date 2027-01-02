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

/** Keeps `data-input` on the page's root while the caller is drawn. */
export function useInputModality(): void {
  useEffect(() => {
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      onPointer();
    };
  }, []);
}
