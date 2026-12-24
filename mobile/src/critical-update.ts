/**
 * Critical updates: an update that fixes something an installed app must not run a moment longer is downloaded and
 * started at once, never left for the next start.
 *
 * Expo's updates load in the background and run the next time the app starts (fallbackToCacheTimeout 0, Expo's
 * default). A fresh install's first start therefore runs the code the store build was made with, whatever has been
 * fixed since. On 4 December 2026 that was build 7's push loop: fixed in an update the day before, it still ran on every
 * new phone's first start, and OpenBot Cloud's edge shut each one out, the terms included. Expo has no mandatory
 * updates of its own; its documented way is a number in the app config that an update raises when it is critical,
 * compared with the running app's (expo/UpdatesAPIDemo). That is what this does: app.config.ts's `criticalUpdate`,
 * from mobile/critical-update.json.
 *
 * Looked for as the app starts, under the launch cover, and each time it comes back to the front. A critical update is
 * downloaded and the app restarted into it; anything else waits for the next start, as before. It imports nothing from
 * the phone, so it is tested without one (tests/critical-update.test.ts); src/critical-update-gate.ts hands it Expo's.
 */

/** The `criticalUpdate` of an app config, or 0 for one made before there was any. */
export function criticalUpdateOf(config: unknown): number {
  const value = (config as { extra?: { criticalUpdate?: unknown } } | null)
    ?.extra?.criticalUpdate;
  return typeof value === "number" && Number.isInteger(value) ? value : 0;
}

/** The `criticalUpdate` an update was published with: its manifest carries the app config it was made from. */
export function manifestCriticalUpdate(manifest: unknown): number {
  return criticalUpdateOf(
    (manifest as { extra?: { expoClient?: unknown } } | null)?.extra
      ?.expoClient,
  );
}

/** What expo-updates gives this (`import * as Updates from "expo-updates"`), the parts used. */
export type UpdatesApi = {
  isEnabled: boolean;
  checkForUpdateAsync(): Promise<{ isAvailable: boolean; manifest?: unknown }>;
  fetchUpdateAsync(): Promise<{ isNew: boolean; manifest?: unknown }>;
  reloadAsync(): Promise<void>;
};

/** How long the check may hold the launch cover. Past it the app opens; a critical update found later still restarts it. */
export const CHECK_WAIT_MS = 3_000;

/**
 * - `none`: no critical update (or none could be found in time, or updates are off): the app goes on.
 * - `restarting`: one was found and downloaded, and the app is restarting into it.
 */
export type CriticalUpdateOutcome = "none" | "restarting";

/**
 * Look for a critical update once, and start it if there is one. `running` is the running app's own `criticalUpdate`.
 * `found` is told as soon as the check has answered, with whether a critical update is on its way, so the launch
 * cover lifts once nothing is coming and stays while one downloads. Never throws: an update service that can't be
 * reached decides nothing.
 */
export async function startCriticalUpdate(
  updates: UpdatesApi,
  running: number,
  found: (critical: boolean) => void = () => {},
  checkWaitMs = CHECK_WAIT_MS,
): Promise<CriticalUpdateOutcome> {
  if (!updates.isEnabled) {
    found(false);
    return "none";
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), checkWaitMs);
  });
  const checking = updates.checkForUpdateAsync().catch(() => null);
  const first = await Promise.race([checking, late]);
  if (first === "late") found(false);
  const checked = first === "late" ? await checking : first;
  clearTimeout(timer);
  const critical =
    checked?.isAvailable === true &&
    manifestCriticalUpdate(checked.manifest) > running;
  if (first !== "late") found(critical);
  if (!critical) return "none";
  try {
    const fetched = await updates.fetchUpdateAsync();
    // `isNew`: what was downloaded is not what is running. Otherwise a restart would run the same code again.
    if (!fetched.isNew) return "none";
    await updates.reloadAsync();
    return "restarting";
  } catch {
    return "none";
  }
}
