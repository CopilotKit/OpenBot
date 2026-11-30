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

/**
 * What a file of emojibase's is served with, from its path after `/emojibase/`
 * (`18.0.0/en/data.json`). `null` for a path that names no version and file.
 *
 * frimousse keeps the data in `localStorage` with its ETag, and in each new session asks with a
 * `HEAD` and compares: with no ETag it downloads the whole file again. The version is in the path,
 * so the file at a path never changes: its ETag is the version and the file, and the browser may
 * keep it for a year. app/serve.ts and the dev server (`emojiData` in vite.config.ts) both send it.
 */
export function emojibaseHeaders(file: string): Record<string, string> | null {
  const slash = file.indexOf("/");
  if (slash <= 0 || slash === file.length - 1 || /["\\\s]/.test(file)) {
    return null;
  }
  return {
    "content-type": "application/json; charset=utf-8",
    etag: `"emojibase-${file.slice(0, slash)}-${file.slice(slash + 1)}"`,
    "cache-control": "public, max-age=31536000, immutable",
  };
}
