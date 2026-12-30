/**
 * A PAGE A BOT WROTE TAKES THE KEYBOARD ONLY WHEN THE PERSON GIVES IT.
 *
 * A page's script may call `focus()` whenever it likes, and in a frame that takes the keyboard from
 * whatever the person is using around it. A page that puts its field back in focus whenever it loses
 * it, or each time it draws itself, took it from the message box: after one press in such a page, a
 * press on the box showed no cursor and what was typed went to the page (measured in Chromium, WebKit
 * and a Mac web view, 22 December 2026).
 *
 * The rule is the browsers' own, `focus-without-user-activation`: a frame's code moves the focus only
 * while the frame has it, or while the person is using the frame. Edge has it from version 158
 * (blogs.windows.com/msedgedev, 14 December 2026); WebKit, which OpenBot Desktop draws in on a Mac,
 * doesn't. So the page is given the rule itself, before any code of its own, in every browser.
 *
 * Nothing changes for the person in the page: a press or Tab goes where it did, and a page they are in
 * moves its own focus as it likes. The frame can't be stopped from outside: `inert` doesn't hold back a
 * script's `focus()` in any of the three, and taking the focus back each time loses letters.
 *
 * SELF-CONTAINED: a generated interface gets this function as text (`FRAME_FOCUS_SCRIPT`), so it uses
 * nothing from outside itself.
 */
export function keepFocusWithThePerson(): void {
  // A page open in a tab of its own has nothing around it to take the focus from.
  if (window.parent === window) return;
  /** The person is pressing here now. The browser gives the frame the focus only after the press. */
  let pressing = false;
  const press = () => {
    pressing = true;
  };
  const over = () => {
    pressing = false;
  };
  for (const type of ["pointerdown", "mousedown", "touchstart"])
    window.addEventListener(type, press, { capture: true, passive: true });
  // The click ends a press, once the page's own handlers for it have run.
  window.addEventListener("click", () => setTimeout(over, 0), true);
  window.addEventListener("pointercancel", over, true);
  window.addEventListener("blur", (event) => {
    if (event.target === window) over();
  });

  const allowed = () => pressing || document.hasFocus();
  for (const proto of [HTMLElement.prototype, SVGElement.prototype]) {
    const focus = proto.focus;
    proto.focus = function (this: HTMLElement & SVGElement, options) {
      if (allowed()) focus.call(this, options);
    };
  }
  const focusWindow = window.focus.bind(window);
  window.focus = () => {
    if (allowed()) focusWindow();
  };

  /*
   * THE CALLS THAT MOVE THE FOCUS AS PART OF SOMETHING ELSE: selecting a field's text, opening or closing a
   * dialog or a popover, clicking a label. Each still does its work. While the person isn't in the page, nothing
   * in it can be focused for the length of the call (`inert`), so the browser has nowhere to move the focus to.
   * An open modal dialog isn't held by `inert` on the page around it, so it is held by its own.
   */
  const withoutFocus = (element: HTMLElement, call: () => unknown) => {
    if (allowed()) return call();
    const held = [
      document.documentElement,
      element,
      ...document.querySelectorAll<HTMLElement>("dialog[open]"),
    ].filter((one) => !one.inert);
    for (const one of held) one.inert = true;
    try {
      return call();
    } finally {
      for (const one of held) one.inert = false;
    }
  };
  const movers: [object | undefined, string[]][] = [
    [
      window.HTMLElement?.prototype,
      ["click", "showPopover", "hidePopover", "togglePopover"],
    ],
    [window.HTMLInputElement?.prototype, ["select"]],
    [window.HTMLTextAreaElement?.prototype, ["select"]],
    [
      window.HTMLDialogElement?.prototype,
      ["show", "showModal", "close", "requestClose"],
    ],
  ];
  for (const [proto, names] of movers)
    for (const name of names) {
      const methods = proto as Record<string, unknown> | undefined;
      const method = methods?.[name];
      if (!methods || typeof method !== "function") continue;
      methods[name] = function (this: HTMLElement, ...given: unknown[]) {
        return withoutFocus(this, () => method.apply(this, given));
      };
    }
}

/**
 * The rule as a script's text, for a frame whose markup is written here rather than bundled. It goes into
 * that markup as it is, so nothing in the function may close a script (`</script`) or open a comment.
 */
export const FRAME_FOCUS_SCRIPT = `(${keepFocusWithThePerson.toString()})();`;
