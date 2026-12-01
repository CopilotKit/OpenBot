// Shared by the viewer's Save screenshot (`liveShot.ts`) and the dev server that saves it
// (`liveShotServer.ts`).
export const LIVE_SHOT_PATH = "/__workbench/shot";
/** A 4K window at twice its size, as a PNG, is under this. */
export const LIVE_SHOT_MAX_BYTES = 40 * 1024 * 1024;
/** Where the server wrote the PNG and its report. */
export type SavedShot = { png: string; json: string };
