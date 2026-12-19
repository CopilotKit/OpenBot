import { expect, test } from "bun:test";
import {
  getHotkey,
  HOTKEYS,
  type Hotkey,
  type HotkeyCombo,
  matchesHotkey,
} from "@/lib/hotkeys/hotkeys";

/**
 * The shortcuts on a keyboard layout that does not write Latin letters.
 *
 * Settings shows New conversation as ⌘N in OpenBot Desktop, and `matchesHotkey` compared
 * `KeyboardEvent.key`. That is right for a layout that moves the letter, such as Dvorak: the key a
 * person presses when told "N" is the one that writes an N. A layout that writes another script has
 * no key that writes an N at all. The N key writes "т" on Russian and "ν" on Greek, so a shortcut
 * Settings lists would never fire for anybody with one of those layouts selected.
 */

const combo = getHotkey("new-chat").combo;

const MAC = /Mac|iPhone|iPad/.test(
  typeof navigator === "undefined" ? "" : navigator.platform,
);
/** Cmd on a Mac, Ctrl elsewhere: what a combo's `mod` is here. */
const mod = MAC ? { metaKey: true } : { ctrlKey: true };

/** A keydown as a browser reports it: `key` from the layout, `code` from the physical key. */
function keydown(
  key: string,
  code: string,
  modifiers: Partial<
    Pick<KeyboardEvent, "shiftKey" | "ctrlKey" | "metaKey" | "altKey">
  > = {},
): KeyboardEvent {
  return {
    key,
    code,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...modifiers,
  } as KeyboardEvent;
}

test("⌘N or Ctrl+N starts a new chat on a layout that writes another script", () => {
  const pressed = [
    ["Russian", keydown("т", "KeyN", mod)],
    ["Greek", keydown("ν", "KeyN", mod)],
  ] as const;

  expect(
    pressed.map(([layout, event]) => [layout, matchesHotkey(event, combo)]),
  ).toEqual([
    ["Russian", true],
    ["Greek", true],
  ]);
});

test("a layout that writes Latin letters still goes by the letter, wherever its key is", () => {
  // Dvorak writes N on the key QWERTY calls L, and B on the key QWERTY calls N.
  expect(matchesHotkey(keydown("n", "KeyL", mod), combo)).toBe(true);
  expect(matchesHotkey(keydown("b", "KeyN", mod), combo)).toBe(false);
});

test("the modifiers are still exact on the physical key", () => {
  // The N key alone, or with Shift, is a letter being typed.
  expect(matchesHotkey(keydown("т", "KeyN"), combo)).toBe(false);
  expect(matchesHotkey(keydown("Т", "KeyN", { shiftKey: true }), combo)).toBe(
    false,
  );
  expect(
    matchesHotkey(
      keydown("Т", "KeyN", { shiftKey: true, ctrlKey: true, metaKey: true }),
      combo,
    ),
  ).toBe(false);
  // A character from another script on some other key is not N, and neither is one on a key that
  // has no letter of its own, nor the modifier key itself.
  expect(matchesHotkey(keydown("ь", "KeyM", mod), combo)).toBe(false);
  expect(matchesHotkey(keydown("ё", "Backquote", mod), combo)).toBe(false);
  expect(
    matchesHotkey(keydown(MAC ? "Meta" : "Control", "MetaLeft", mod), combo),
  ).toBe(false);
});

test("The command palette's Cmd/Ctrl+K is the K key on any layout, and exact about its modifier", () => {
  const menu = getHotkey("command-menu").combo;
  // Russian writes "л" on the K key.
  expect(matchesHotkey(keydown("л", "KeyK", mod), menu)).toBe(true);
  expect(matchesHotkey(keydown("k", "KeyK", mod), menu)).toBe(true);
  // Without its modifier it is a letter being typed, and with Shift it is something else.
  expect(matchesHotkey(keydown("k", "KeyK"), menu)).toBe(false);
  expect(
    matchesHotkey(keydown("K", "KeyK", { ...mod, shiftKey: true }), menu),
  ).toBe(false);
});

/*
 * NO SHORTCUT IS WHAT TYPING IS. A key that writes a character, alone or with Shift, is a person
 * typing, and typing anywhere in a conversation writes in its message box (type-to-focus.ts). New
 * conversation was Shift+N and took the capital N of anybody who started a message with one before
 * clicking the box (Jordan, #openbot-dogfooding, December 2026). Every combo, in a browser, on a Mac
 * and in OpenBot Desktop, holds Cmd, Ctrl or Alt, or is a key that writes nothing.
 */
test("no shortcut is a character on its own, or Shift and a character", () => {
  const typing = (HOTKEYS as readonly Hotkey[]).flatMap((hotkey) =>
    [hotkey.combo, hotkey.mac, ...(hotkey.desktopCombos ?? [])]
      .filter(
        (keys): keys is HotkeyCombo =>
          keys !== undefined &&
          !keys.mod &&
          !keys.alt &&
          [...keys.key].length === 1,
      )
      .map((keys) => `${hotkey.id}: ${JSON.stringify(keys)}`),
  );
  expect(typing).toEqual([]);
});
