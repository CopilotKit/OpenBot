import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { startTransition, useEffect, useLayoutEffect, useState } from "react";
import { Composer } from "@/components/channels/composer/composer";
import { settleReactWork } from "./settle-react-work";

/**
 * THE FIRST LETTER STAYS FIRST.
 *
 * Seen in CI (issue #2699): the browser test typed "Go with the ledger direction, but warmer" into a
 * conversation's box, and the box read "o with the ledger direction, but warmerG". The caret had
 * gone back in front of the first letter, and everything after it was typed there.
 *
 * The conversation screen passes the composer a new `agents` array on every render. PromptArea
 * writes `value` back into the box from an effect that also re-runs when its triggers or its
 * `onChange` change. A render that is not urgent runs its effects later, so a key pressed after such
 * a render is on screen and before its effects ran had that effect run with the box's old, empty
 * `value`: the box was emptied, then the render for the letter put it back with the caret at 0.
 *
 * This draws that order on purpose. The screen re-renders in a transition, and the first key goes in
 * after the render is committed and before its effects have run, as a key does when a person types
 * while the conversation is still loading.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function editorOf(container: HTMLElement): HTMLElement {
  return container.querySelector("[contenteditable]") as HTMLElement;
}

/** One key, as the browser types it: the letter goes in at the caret, then `input` is sent. */
function typeAtCaret(editor: HTMLElement, letter: string) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) throw new Error("no caret");
  const range = selection.getRangeAt(0);
  const node = range.startContainer;
  const offset = range.startOffset;
  if (node.nodeType === Node.TEXT_NODE) {
    (node as Text).insertData(offset, letter);
    selection.collapse(node, offset + 1);
  } else {
    const typed = document.createTextNode(letter);
    node.insertBefore(typed, node.childNodes[offset] ?? null);
    selection.collapse(typed, 1);
  }
  editor.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: letter,
    }),
  );
}

let rerenderScreen: () => void = () => {};

/** A conversation screen: it hands the composer a new `agents` array each time it draws. */
function Screen() {
  const [round, setRound] = useState(0);
  useEffect(() => {
    rerenderScreen = () => startTransition(() => setRound(1));
  }, []);
  // After the transition's render is on screen, and before its effects run.
  useLayoutEffect(() => {
    if (round !== 1) return;
    queueMicrotask(() => {
      const editor = document.querySelector("[contenteditable]");
      if (editor instanceof HTMLElement) typeAtCaret(editor, "G");
    });
  }, [round]);
  return (
    <Composer
      agents={[
        { id: "design-bot", name: "Design Bot", avatarSeed: "design-bot" },
      ]}
      compact
      onSubmit={async () => {}}
    />
  );
}

test("a key pressed while the screen redraws stays where it was typed, and the caret stays after it", async () => {
  const view = render(<Screen />);
  await settleReactWork();
  const editor = editorOf(view.container);
  editor.focus();
  window.getSelection()?.collapse(editor, 0);

  // Outside act, so the transition and its effects run on React's own schedule, as in a browser.
  const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  try {
    rerenderScreen();
    await waitFor(() => expect(editor.textContent).toBe("G"));
    // Every render and effect that the first key started has finished.
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  }

  expect(window.getSelection()?.anchorOffset).toBe(1);
  await act(async () => {
    for (const letter of "o with the ledger direction, but warmer")
      typeAtCaret(editor, letter);
  });
  expect(editor.textContent).toBe("Go with the ledger direction, but warmer");
});
