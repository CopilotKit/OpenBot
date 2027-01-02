/**
 * Whether the person's last press was a key, not a pointer: a change made from the keyboard leaves
 * focus somewhere the keyboard can carry on from; one made with a pointer leaves it be.
 */
let keyboard = false;

if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.metaKey && !event.ctrlKey) keyboard = true;
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    () => {
      keyboard = false;
    },
    true,
  );
}

export const lastPressWasKey = () => keyboard;
