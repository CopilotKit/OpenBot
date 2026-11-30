// Workbench only. Saves a screenshot the viewer took of its window (`liveShot.ts`), with the page's
// report, so whoever asked for it (a person, or an agent reading the folder) has the file.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SavedShot } from "./liveShotContract";
import { shotName } from "./shotName";

export { LIVE_SHOT_MAX_BYTES, LIVE_SHOT_PATH } from "./liveShotContract";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type LiveShot = {
  scene: string;
  fake?: string;
  /** The PNG, base64, without a `data:` prefix. */
  png: string;
  report: unknown;
};

export function parseLiveShot(text: string): LiveShot | string {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return "The screenshot is not valid JSON.";
  }
  if (typeof body !== "object" || body === null)
    return "The screenshot is not an object.";
  const { scene, fake, png, report } = body as Record<string, unknown>;
  if (typeof scene !== "string" || !/^[\w-]+$/.test(scene))
    return "The screenshot names no view.";
  if (fake !== undefined && typeof fake !== "string")
    return "The screenshot's fake state is not text.";
  if (typeof png !== "string") return "The screenshot has no image.";
  const bytes = Buffer.from(png, "base64");
  if (!PNG_SIGNATURE.every((byte, i) => bytes[i] === byte))
    return "The screenshot's image is not a PNG.";
  return { scene, fake, png, report };
}

/** `2026-11-30T09-41-07`: sorts by time, and is a file name on every system. */
export function stamp(at: Date): string {
  return at.toISOString().slice(0, 19).replaceAll(":", "-");
}

/**
 * Writes `live-<view>[.<fake>]-<time>.png` and its `.json`, then copies both to `latest.png` and
 * `latest.json`, so the newest screenshot is always at one path.
 */
export function saveLiveShot(
  dir: string,
  shot: LiveShot,
  at = new Date(),
): SavedShot {
  mkdirSync(dir, { recursive: true });
  const base = join(dir, `live-${shotName(shot)}-${stamp(at)}`);
  const saved = { png: `${base}.png`, json: `${base}.json` };
  writeFileSync(saved.png, Buffer.from(shot.png, "base64"));
  writeFileSync(
    saved.json,
    `${JSON.stringify({ capturedAt: at.toISOString(), ...(shot.report as object) }, null, 2)}\n`,
  );
  copyFileSync(saved.png, join(dir, "latest.png"));
  copyFileSync(saved.json, join(dir, "latest.json"));
  return saved;
}
