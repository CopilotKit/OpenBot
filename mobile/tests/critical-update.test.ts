/**
 * Critical updates (src/critical-update.ts): a fix an installed app must not run a moment longer starts at once, a
 * fresh install's first start included, rather than at the next start as Expo's updates do by default. On 4 December
 * 2026 the push loop's fix was in an update, and every new phone's first start still ran build 7's loop.
 *
 * Expo's update service is stood in for with what expo-updates 58 answers: `checkForUpdateAsync` with the update's
 * manifest (the expo-updates protocol's, whose `extra.expoClient` is the app config the update was made from), and
 * `fetchUpdateAsync` with `isNew` for an update that isn't the one running.
 */
import { expect, test } from "bun:test";
import appConfig from "../app.config";
import kept from "../critical-update.json";
import {
  criticalUpdateOf,
  manifestCriticalUpdate,
  startCriticalUpdate,
  type UpdatesApi,
} from "../src/critical-update";

/** An update's manifest as EAS Update serves it, made from the app config with `criticalUpdate` at `index`. */
function manifest(index: number | undefined) {
  const { criticalUpdate: _own, ...extra } = appConfig.extra ?? {};
  return {
    id: "01a23d2f-6fd4-73eb-8a83-92deb6ee9161",
    createdAt: "2026-12-03T18:34:08.724Z",
    runtimeVersion: "4f1c0e1f8f2b6a9d",
    launchAsset: { url: "https://assets.eas.dev/bundle.js" },
    assets: [],
    metadata: {},
    extra: {
      eas: { projectId: "a3eaf66f-8f47-4b70-834e-bbcc2b1a8c69" },
      expoClient: {
        ...appConfig,
        extra: {
          ...extra,
          ...(index === undefined ? {} : { criticalUpdate: index }),
        },
      },
    },
  };
}

/** Expo's update service, answering with `available` (or nothing), and what the app asked it to do. */
function service(available: ReturnType<typeof manifest> | null, wait = 0) {
  const did: string[] = [];
  const updates: UpdatesApi = {
    isEnabled: true,
    async checkForUpdateAsync() {
      did.push("check");
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      return available
        ? { isAvailable: true, manifest: available }
        : { isAvailable: false };
    },
    async fetchUpdateAsync() {
      did.push("fetch");
      return available
        ? { isNew: true, manifest: available }
        : { isNew: false };
    },
    async reloadAsync() {
      did.push("restart");
    },
  };
  return { updates, did };
}

test("the app's own number comes from critical-update.json, and is read back from its config", () => {
  expect(criticalUpdateOf(appConfig)).toBe(kept.index);
  expect(manifestCriticalUpdate(manifest(4))).toBe(4);
  // An update made before there were critical updates is not one.
  expect(manifestCriticalUpdate(manifest(undefined))).toBe(0);
  expect(criticalUpdateOf(null)).toBe(0);
});

test("a fresh install whose store build is older than a critical update starts the update at once", async () => {
  const { updates, did } = service(manifest(2));
  const told: boolean[] = [];
  expect(
    await startCriticalUpdate(updates, 1, (found) => told.push(found)),
  ).toBe("restarting");
  expect(did).toEqual(["check", "fetch", "restart"]);
  // The launch cover is told one is coming, so it stays up until the restart.
  expect(told).toEqual([true]);
});

test("an update that isn't critical waits for the next start, as Expo's updates do", async () => {
  const { updates, did } = service(manifest(1));
  const told: boolean[] = [];
  expect(
    await startCriticalUpdate(updates, 1, (found) => told.push(found)),
  ).toBe("none");
  expect(did).toEqual(["check"]);
  expect(told).toEqual([false]);
});

test("running the critical update already, the app doesn't restart again", async () => {
  const { updates, did } = service(null);
  expect(await startCriticalUpdate(updates, 2)).toBe("none");
  expect(did).toEqual(["check"]);
});

test("a slow update service doesn't hold the app shut, and a critical update it finds later still starts", async () => {
  const { updates, did } = service(manifest(3), 120);
  const told: boolean[] = [];
  const outcome = startCriticalUpdate(
    updates,
    1,
    (found) => told.push(found),
    30,
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  // Past the wait: the cover is told nothing is coming, and lifts.
  expect(told).toEqual([false]);
  expect(await outcome).toBe("restarting");
  expect(did).toEqual(["check", "fetch", "restart"]);
});

test("an update service that can't be reached, or updates turned off, decide nothing", async () => {
  const unreachable: UpdatesApi = {
    isEnabled: true,
    checkForUpdateAsync: async () => {
      throw new Error("The network connection was lost.");
    },
    fetchUpdateAsync: async () => ({ isNew: false }),
    reloadAsync: async () => {},
  };
  expect(await startCriticalUpdate(unreachable, 1)).toBe("none");
  const { updates, did } = service(manifest(9));
  expect(await startCriticalUpdate({ ...updates, isEnabled: false }, 1)).toBe(
    "none",
  );
  expect(did).toEqual([]);
});
