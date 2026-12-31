import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import {
  ApiError,
  ME,
  ORGANIZATION_ID,
  onOrganizationMoved,
  organizationsHeld,
} from "./api";
import { deleteDevice, registerDevice } from "./api/generated/devices/devices";
import { authClient } from "./auth";
import { chosenUrl } from "./chosen-server";
import { fullJitter } from "./shared-copy/retry-wait";

/**
 * Where the id this phone is registered under is kept. One for each OpenBot: an OpenBot the person chose is never told
 * the id another knows the phone by, and never takes the phone as turned on because another did. The OpenBot the app
 * was built for keeps the name it has always had.
 */
const key = chosenUrl
  ? `openbot-${new URL(chosenUrl).host}-device-id`.replace(
      /[^a-zA-Z0-9._-]/g,
      "-",
    )
  : "openbot-device-id";

/** A device push token as one string, to tell whether Expo handed over a token the phone has already registered. */
const tokenKey = (device: Notifications.DevicePushToken) =>
  typeof device.data === "string" ? device.data : JSON.stringify(device.data);

/** The device push token this phone last registered with, while the app runs. */
let registeredDevice: Notifications.DevicePushToken | undefined;

/**
 * Register the phone for push, in every organization the person is in. With the device push token Expo handed to a
 * push token listener (`devicePushToken`), that token is registered; without one, the phone is asked for its token.
 *
 * Asking the phone for its token tells every push token listener the token it gave, changed or not (expo-notifications'
 * native PushTokenModule sends `onDevicePushToken` after each fetch, on iOS and Android). So a listener passes the token
 * it was handed, and is never the one that asks: build 7 asked from inside its listener, which told the listener again,
 * and registered some 10,000 times a minute until the deployment's rate limit shut the phone out.
 */
export async function registerPush(
  devicePushToken?: Notifications.DevicePushToken,
) {
  if (!Device.isDevice)
    throw new Error(
      "Register push notifications on a physical device using a signed development build.",
    );
  if (Platform.OS !== "ios" && Platform.OS !== "android")
    throw new Error("Native push requires iOS or Android.");
  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId ??
    Constants.easConfig?.projectId;
  if (typeof projectId !== "string" || !projectId)
    throw new Error(
      "Configure the EAS project and APNs/FCM credentials before enabling push.",
    );
  if (Platform.OS === "android")
    await Notifications.setNotificationChannelAsync("openbot", {
      name: "OpenBot",
      importance: Notifications.AndroidImportance.HIGH,
    });
  let permission = await Notifications.getPermissionsAsync();
  if (permission.status !== "granted")
    permission = await Notifications.requestPermissionsAsync();
  if (permission.status !== "granted")
    throw new Error("Notification permission was not granted.");
  const device =
    devicePushToken ?? (await Notifications.getDevicePushTokenAsync());
  const { data: token } = await Notifications.getExpoPushTokenAsync({
    projectId,
    devicePushToken: device,
  });
  let id = await SecureStore.getItemAsync(key);
  if (!id) {
    id = Crypto.randomUUID();
    await SecureStore.setItemAsync(key, id);
  }
  // Registered under the id this install made, in every organization the person is in, so a Bot in any of them can
  // reach the phone, and sign-out takes it off each (unregisterPush). Sent again, a token Expo has changed replaces
  // the old one rather than adding a second phone.
  const registration = { token, projectId, platform: Platform.OS };
  const held = await organizationsHeld();
  const where =
    held.length > 0 ? held.map((each) => each.id) : [ORGANIZATION_ID];
  const failures: unknown[] = [];
  for (const organization of where) {
    try {
      await registerDevice(organization, ME, id, registration);
    } catch (error) {
      // Refused as too many: the limit is on the phone, so the other organizations would be refused too.
      if (tooMany(error)) throw error;
      failures.push(error);
    }
  }
  // Registered nowhere: say why. Refused by some organizations only (one that turned push off), the rest still reach it.
  if (failures.length === where.length) throw failures[0];
  registeredDevice = device;
  return id;
}

const tooMany = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 429;
/**
 * Whether this phone gets push notifications: the person allowed them, and the app registered the
 * phone (it keeps the id it registered under until sign-out takes it off).
 */
export async function pushTurnedOn(): Promise<boolean> {
  if (!Device.isDevice) return false;
  const permission = await Notifications.getPermissionsAsync();
  if (permission.status !== "granted") return false;
  return Boolean(await SecureStore.getItemAsync(key));
}
/**
 * Whether to offer notifications again to somebody who just signed in: this iPhone allows them, so they were turned
 * on here before, and it holds no id now. Signing out takes the id away too, and nothing on the phone tells that from
 * an id it lost, so this only offers: the person turns them on. Not on Android, where versions before 13 allow
 * notifications without anybody turning them on. Never asks for permission, and registers nothing.
 */
export async function offersPushAgain(): Promise<boolean> {
  if (Platform.OS !== "ios" || !Device.isDevice) return false;
  if (!authClient.signedInSinceStart()) return false;
  const permission = await Notifications.getPermissionsAsync();
  if (permission.status !== "granted") return false;
  return !(await SecureStore.getItemAsync(key));
}
/**
 * Register again, each time the app starts signed in, on a phone the person already turned
 * notifications on for: a push token Expo changed since replaces the old one, and a phone the server
 * dropped (Expo said it stopped taking them) is registered again. Never asks for permission.
 */
export async function renewPush(
  devicePushToken?: Notifications.DevicePushToken,
): Promise<void> {
  if (await pushTurnedOn()) await registerPush(devicePushToken);
}

/**
 * A registration asked for: with the newest token Expo handed over, if one asked; whether anything but a token asked
 * (`always`: a start or a move registers even with the token already registered); and whether to ask the phone for its
 * token rather than use the one last registered (`fresh`: a start, so a token changed while the app was closed is sent).
 */
type Wanted = {
  device?: Notifications.DevicePushToken;
  always: boolean;
  fresh: boolean;
};
/** Two asks as one: the newer token, and every reason either had. */
const together = (older: Wanted, newer: Wanted): Wanted => ({
  device: newer.device ?? older.device,
  always: older.always || newer.always,
  fresh: older.fresh || newer.fresh,
});

/** Refused as too many with no Retry-After, the first wait; it doubles with each refusal in a row, up to the longest. */
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 30 * 60_000;

/**
 * Keep the phone registered while somebody is signed in: now, each time they come to work in another organization
 * (one they just joined is registered in too), and each time the phone's push token changes. Never asks for
 * permission: a phone the person didn't turn notifications on for is left alone. Returns how to stop.
 *
 * One registration runs at a time. Whatever asks for one while it runs (a move, a token) makes one more after it, with
 * the newest token, however many asked. Told a token the phone has already registered (Expo tells the listener the
 * token each time the phone is asked for it), it registers nothing. Refused as too many, it waits out the server's
 * Retry-After, or a wait that doubles with each refusal, then tries once more.
 */
export function keepPushRegistered(): () => void {
  let stopped = false;
  let running = false;
  /** The registration asked for next, everything that asked for it since the last one started taken together. */
  let next: Wanted | undefined;
  let waitUntil = 0;
  let refusals = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ask = (wanted: Wanted) => {
    if (stopped) return;
    next = next ? together(next, wanted) : wanted;
    void run();
  };

  async function run(): Promise<void> {
    if (running || stopped || !next) return;
    const wait = waitUntil - Date.now();
    if (wait > 0) {
      timer ??= setTimeout(() => {
        timer = undefined;
        void run();
      }, wait);
      return;
    }
    const now = next;
    next = undefined;
    // Only told the token it already has: nothing to register.
    if (
      !now.always &&
      now.device &&
      registeredDevice &&
      tokenKey(now.device) === tokenKey(registeredDevice)
    )
      return;
    running = true;
    try {
      // A move registers with the token already known, so the phone isn't asked for it (and the listener told) again.
      await renewPush(now.device ?? (now.fresh ? undefined : registeredDevice));
      refusals = 0;
    } catch (error) {
      if (tooMany(error)) {
        refusals += 1;
        // The server's Retry-After as it is, else a random time up to the doubling wait.
        const backOff = fullJitter(
          Math.min(FIRST_WAIT_MS * 2 ** (refusals - 1), LONGEST_WAIT_MS),
        );
        waitUntil =
          Date.now() + Math.min(error.retryAfterMs ?? backOff, LONGEST_WAIT_MS);
        // Tried again once the wait is over, with whatever asked in the meantime.
        next = next ? together(now, next) : now;
      }
      // Any other failure is left until something asks again, as before.
    } finally {
      running = false;
    }
    void run();
  }

  ask({ always: true, fresh: true });
  const leaveMoves = onOrganizationMoved(() =>
    ask({ always: true, fresh: false }),
  );
  const tokens = Notifications.addPushTokenListener((device) =>
    ask({ device, always: false, fresh: false }),
  );
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    leaveMoves();
    tokens.remove();
  };
}
/**
 * Stop push notifications to this phone, from every organization the person is in: a device is registered in each
 * organization it gets notifications from, so signing out removes it from each.
 */
export async function unregisterPush() {
  const id = await SecureStore.getItemAsync(key);
  if (!id) return;
  // None, for somebody in no organization any more: there is nothing to take the phone off, and they can still sign out.
  for (const organization of await organizationsHeld()) {
    try {
      await deleteDevice(organization.id, ME, id);
    } catch (error) {
      // Removed already, or never registered there: by another sign-out, or by OpenBot once Expo said the phone
      // stopped taking them.
      if (error instanceof ApiError && error.status === 404) continue;
      throw error;
    }
  }
  // Signed out, the phone is nobody's: not registered again at the next start until turned on.
  await SecureStore.deleteItemAsync(key);
}
