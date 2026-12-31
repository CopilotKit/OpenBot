/**
 * Appearance on the phone (src/appearance.ts): the web app's rule for a kept theme, kept on this phone across a
 * restart, and drawn only where this OpenBot offers the new design. The store runs as the app runs it, over a stand-in
 * for the phone's secure store that keeps strings by key as the real one does, and a record of what was drawn in place
 * of Uniwind.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseStoredTheme,
  resolveDarkTheme,
  THEME_PREFERENCES,
} from "../../app/src/lib/theme";
import { DESKTOP_DOWNLOAD_URL } from "../src/account/help-links";
import {
  APPEARANCE_CHOICES,
  APPEARANCE_KEY,
  type AppearanceChoice,
  createAppearance,
  drawnAppearance,
  isDark,
  parseKeptAppearance,
} from "../src/appearance";

/** A phone: its secure store, and what it drew, in order. */
function phone() {
  const store = new Map<string, string>();
  const drawn: AppearanceChoice[] = [];
  return {
    store,
    drawn,
    /** The app starting on this phone, as use-appearance.ts starts it. */
    start: () =>
      createAppearance({
        read: () => store.get(APPEARANCE_KEY) ?? null,
        write: async (value) => {
          store.set(APPEARANCE_KEY, value);
        },
        forget: async () => {
          store.delete(APPEARANCE_KEY);
        },
        draw: (choice) => drawn.push(choice),
      }),
  };
}

test("a kept choice reads as the web app reads its kept theme, and is dark when the web app's would be", () => {
  const kept = [
    null,
    undefined,
    "",
    "light",
    "dark",
    "system",
    "Dark",
    "sepia",
  ];
  for (const value of kept)
    expect(parseKeptAppearance(value)).toBe(parseStoredTheme(value ?? null));
  for (const choice of THEME_PREFERENCES)
    for (const systemDark of [true, false])
      expect(isDark(choice, systemDark)).toBe(
        resolveDarkTheme(choice, systemDark),
      );
  // The same three choices as the web app's, drawn Light, Dark, System, as its new design draws them.
  expect(APPEARANCE_CHOICES.map((choice) => choice.value)).toEqual([
    "light",
    "dark",
    "system",
  ]);
  expect([...APPEARANCE_CHOICES.map((c) => c.value)].sort()).toEqual(
    [...THEME_PREFERENCES].sort(),
  );
});

test("a fresh phone follows the system and draws nothing of its own", () => {
  const device = phone();
  const appearance = device.start();
  expect(appearance.choice()).toBe("system");
  expect(device.drawn).toEqual([]);
});

test("a choice is drawn at once, kept, and drawn again as the app next starts; System forgets it", async () => {
  const device = phone();
  const first = device.start();
  await first.choose("dark");
  expect(device.drawn).toEqual(["dark"]);
  expect(device.store.get(APPEARANCE_KEY)).toBe("dark");

  // The app starts again: the first frame is already dark.
  device.drawn.length = 0;
  const second = device.start();
  expect(second.choice()).toBe("dark");
  expect(device.drawn).toEqual(["dark"]);

  await second.choose("light");
  expect(device.store.get(APPEARANCE_KEY)).toBe("light");
  await second.choose("system");
  expect(device.drawn).toEqual(["dark", "light", "system"]);
  expect(device.store.has(APPEARANCE_KEY)).toBe(false);

  device.drawn.length = 0;
  expect(device.start().choice()).toBe("system");
  expect(device.drawn).toEqual([]);
});

test("where this OpenBot doesn't offer the new design the phone follows the system, and the choice comes back where it does", async () => {
  const device = phone();
  device.store.set(APPEARANCE_KEY, "dark");
  const appearance = device.start();
  // Before the answer, the kept choice: no flash at start.
  expect(device.drawn).toEqual(["dark"]);
  appearance.offered(false);
  expect(appearance.drawn()).toBe("system");
  // Not forgotten: still the person's choice, and still kept.
  expect(appearance.choice()).toBe("dark");
  expect(device.store.get(APPEARANCE_KEY)).toBe("dark");
  appearance.offered(true);
  expect(device.drawn).toEqual(["dark", "system", "dark"]);
  // Signed out (no answer): the kept choice.
  appearance.offered(undefined);
  expect(appearance.drawn()).toBe("dark");

  expect(drawnAppearance("light", false)).toBe("system");
  expect(drawnAppearance("light", undefined)).toBe("light");
});

test("a phone that can't read its store opens following the system", () => {
  const appearance = createAppearance({
    read: () => {
      throw new Error("User interaction is not allowed.");
    },
    write: async () => {},
    forget: async () => {},
    draw: () => {
      throw new Error("drew something");
    },
  });
  expect(appearance.choice()).toBe("system");
});

test("Help's Get the desktop app opens the page the web app's does", () => {
  // The web app's file draws its menu item with the web app's own components, so its address is read from it.
  const web = readFileSync(
    join(
      import.meta.dir,
      "../../app/src/components/app-sidebar/desktop-app-item.tsx",
    ),
    "utf8",
  );
  expect(web).toContain(
    `export const DESKTOP_DOWNLOAD_URL = "${DESKTOP_DOWNLOAD_URL}";`,
  );
});
