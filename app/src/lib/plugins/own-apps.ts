/**
 * THE APPS OPENBOT RUNS ITSELF: first-party and in-process, every Bot's already, reached with no
 * credential (`auth: builtin` in the API). The server names them by these keys (`ROUTINES_APP`,
 * `SETTINGS_APP`) and answers `logo: null` for them on purpose, since there is nothing to load.
 *
 * One list, so everything that treats them as OpenBot's own reads the same keys: their steps' words
 * (`own-step-words.ts`) and their marks (`PluginLogo`, where a key here with no mark is a type error
 * and the tile guard fails).
 */
export const OWN_APPS = ["routines", "openbot-settings"] as const;

export type OwnApp = (typeof OWN_APPS)[number];

/** The app's key, when it is one OpenBot runs itself, matched exactly: never a vendor's by name. */
export function ownApp(key: string | null | undefined): OwnApp | undefined {
  return OWN_APPS.find((own) => own === key);
}
