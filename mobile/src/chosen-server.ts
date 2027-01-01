/**
 * Which OpenBot this app talks to: the one it was built for (EXPO_PUBLIC_SERVER_URL, which is OpenBot Cloud in the
 * app from the stores), or a company's own that the person chose at sign-in (app/own-openbot.tsx).
 *
 * It is read once, as the app starts, and stays the same until the app starts again: choosing another keeps the choice
 * and starts the app over (./change-server.ts). So nothing in memory, no open connection and no answer on a screen is
 * ever carried from one OpenBot to another, and everything that names an address can take it as fixed.
 */
import * as SecureStore from "expo-secure-store";
import { CLOUD, serverOrigin } from "./server-address";

const configured = process.env.EXPO_PUBLIC_SERVER_URL;
if (!configured)
  throw new Error(
    "Set EXPO_PUBLIC_SERVER_URL to your OpenBot deployment before building OpenBot Mobile.",
  );
const endpoint = new URL(configured);
if (
  endpoint.protocol !== "https:" &&
  !(__DEV__ && endpoint.protocol === "http:")
)
  throw new Error("OpenBot native sign-in requires HTTPS.");
if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
  throw new Error(
    "Use the public deployment URL without credentials or query parameters.",
  );

/** The OpenBot this app was built for. */
export const builtForUrl = endpoint.origin;

/** What to call it: OpenBot Cloud by name, any other by its address. */
export const builtForName =
  builtForUrl === CLOUD ? "OpenBot Cloud" : endpoint.host;

const KEY = "openbot-server";

/** The OpenBot the person chose, or null for the one the app was built for. */
function readChoice(): string | null {
  try {
    const kept = SecureStore.getItem(KEY);
    const origin = kept ? serverOrigin(kept, __DEV__) : undefined;
    return origin && origin !== builtForUrl ? origin : null;
  } catch {
    // A phone that can't read it opens on the OpenBot the app was built for, where nobody is signed in by mistake:
    // each OpenBot's sign-in is kept under its own name.
    return null;
  }
}

/** The address of the person's own choice, or null when the app talks to the OpenBot it was built for. */
export const chosenUrl = readChoice();

/** The OpenBot this app talks to. */
export const serverUrl = chosenUrl ?? builtForUrl;

/** Keep `origin` as the OpenBot to talk to from the next start on. */
export async function keepChoice(origin: string): Promise<void> {
  if (origin === builtForUrl) await SecureStore.deleteItemAsync(KEY);
  else
    await SecureStore.setItemAsync(KEY, origin, {
      // Readable whenever the app can start, the phone locked again or not.
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
}
