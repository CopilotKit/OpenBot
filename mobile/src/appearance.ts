/**
 * Appearance, on Account in the new design: Light, Dark or System, kept on this phone and nowhere else. System follows
 * the phone's own light or dark setting and is where everybody starts, as the web app's Theme does
 * (app/src/lib/theme.ts): nothing kept is System, and choosing System forgets what was kept. The choice is the
 * device's, as ChatGPT's and the web app's are, since the system it follows is this phone's.
 *
 * Off the new design the phone is today's app, which follows the system: a choice kept while the new design was
 * offered is not drawn where this OpenBot says it isn't, and is drawn again once it is. Until the answer is in (at
 * start, signed out) the kept choice is drawn, so the app opens in it with no flash.
 *
 * This file stays free of the app's packages so its rule is tested on its own (tests/appearance.test.ts, which also
 * holds it to the web app's answers). ./use-appearance.ts keeps it in the phone's secure store and draws it through
 * Uniwind, which sets React Native's colour scheme and so the native chrome's.
 */

/** What a person chose: the phone's own light or dark, or one of their own. */
export type AppearanceChoice = "system" | "light" | "dark";

/** The choices, in the order Account draws them, as the web app's new design does. */
export const APPEARANCE_CHOICES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
] as const satisfies ReadonlyArray<{ value: AppearanceChoice; label: string }>;

/** Where the phone keeps the choice. The store's keys take letters, digits, ".", "-" and "_" only. */
export const APPEARANCE_KEY = "openbot.appearance";

/** The kept choice. Nothing kept, or anything unknown, is System. */
export function parseKeptAppearance(
  value: string | null | undefined,
): AppearanceChoice {
  return value === "light" || value === "dark" ? value : "system";
}

/**
 * What the phone draws: the choice while the new design is offered or not known yet, System where this OpenBot says
 * the new design isn't offered (`offered` false).
 */
export function drawnAppearance(
  choice: AppearanceChoice,
  offered: boolean | undefined,
): AppearanceChoice {
  return offered === false ? "system" : choice;
}

/** Whether the app is dark: the person's own choice, or the phone's when they follow it. */
export function isDark(choice: AppearanceChoice, systemDark: boolean): boolean {
  return choice === "system" ? systemDark : choice === "dark";
}

/** What the store needs from the phone: its secure store, and the one call that draws a theme. */
export type AppearanceEffects = {
  /** The kept value, read at once, so the app's first frame is already in it. */
  read: () => string | null;
  write: (value: string) => Promise<void>;
  forget: () => Promise<void>;
  /** Draw it: Uniwind's classes and React Native's colour scheme, which the native chrome follows. */
  draw: (choice: AppearanceChoice) => void;
};

export type AppearanceStore = {
  /** The person's choice, drawn or not. */
  choice: () => AppearanceChoice;
  /** What the phone draws now. */
  drawn: () => AppearanceChoice;
  subscribe: (listener: () => void) => () => void;
  /** Choose: drawn at once, and kept for the next start. */
  choose: (next: AppearanceChoice) => Promise<void>;
  /** Whether this OpenBot offers the new design, once it has said; undefined while it hasn't. */
  offered: (on: boolean | undefined) => void;
};

/**
 * The phone's appearance, read from what it kept and drawn at once. The phone starts following the system (its
 * Info.plist and manifest say "automatic"), so only a choice of the person's own is drawn at start.
 */
export function createAppearance(effects: AppearanceEffects): AppearanceStore {
  let choice = parseKeptAppearance(readKept(effects));
  let offered: boolean | undefined;
  let drawn: AppearanceChoice = "system";
  const listeners = new Set<() => void>();
  const draw = () => {
    const next = drawnAppearance(choice, offered);
    if (next === drawn) return;
    drawn = next;
    effects.draw(next);
  };
  draw();
  return {
    choice: () => choice,
    drawn: () => drawn,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async choose(next) {
      if (next === choice) return;
      choice = next;
      draw();
      for (const listener of [...listeners]) listener();
      // System keeps nothing, as the web app's Theme keeps nothing for it.
      await (next === "system" ? effects.forget() : effects.write(next));
    },
    offered(on) {
      offered = on;
      draw();
    },
  };
}

/** A phone that can't read its store (locked before its first unlock) opens following the system. */
function readKept(effects: AppearanceEffects): string | null {
  try {
    return effects.read();
  } catch {
    return null;
  }
}
