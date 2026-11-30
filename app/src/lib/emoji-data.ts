/**
 * Where the emoji picker reads its emoji from: this app's own address, never a CDN.
 *
 * The files are `emojibase-data`'s, at the version `app/package.json` pins. The build copies them
 * into `dist` and the dev server answers them from `node_modules` (`emojiData` in vite.config.ts),
 * so nothing is committed. The version is part of the address because the picker keeps the data
 * in `localStorage` by its address: a new version is a new address, and a fresh download.
 * vite.config.ts refuses to start when the version here is not the one installed.
 */
export const EMOJIBASE_VERSION = "18.0.0";

export const EMOJIBASE_URL = `/emojibase/${EMOJIBASE_VERSION}`;

/**
 * The address the picker fetches from: `EMOJIBASE_URL` under the path the app is served at. The app
 * is served at `/`, but the workbench serves it at `/__app/`, and a bare `/emojibase` there is the
 * workbench's own page, not the data.
 */
export const EMOJIBASE_ADDRESS = `${(import.meta.env?.BASE_URL ?? "/").replace(/\/$/, "")}${EMOJIBASE_URL}`;

/** The files the picker asks for, for each language. OpenBot asks in English. */
export const EMOJIBASE_FILES = ["en/data.json", "en/messages.json"] as const;
