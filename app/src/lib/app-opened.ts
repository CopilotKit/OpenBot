import { recordAppOpen } from "@/lib/api/generated/product-events/product-events";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { type DesktopUsageData, invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";

/**
 * That the person opened the signed-in app (`recordAppOpen`): once each time the app loads signed
 * in, whether they signed in just now or already had a session. Opening the app, as other products
 * count it ("Application Opened" at each launch), rather than any one thing done in it.
 *
 * The request names nothing: OpenBot reads which app it was (the web app or the OpenBot Desktop
 * window) from the `OpenBot-Client` header, and the person from the session, and counts it under
 * their pseudonym. Where OpenBot has product telemetry off it is accepted and dropped, so outside
 * Desktop the page always sends it and OpenBot decides.
 *
 * Inside the Desktop window, Desktop decides too: the page asks it (`usage_data`) and sends nothing
 * unless it says usage data is sent. A release build of Desktop always says so; an older Desktop
 * answers by its own switch. A Desktop that can't answer (a refusal) is not sending, as far as this
 * page knows.
 */

/** What the page does, kept here so a test can stand in for Desktop. */
export const appOpenedDeps = {
  inDesktop: (): boolean => desktopShell() !== null,
  usageData: (): Promise<DesktopUsageData> =>
    invokeDesktop<DesktopUsageData>("usage_data"),
};

let once: Promise<void> | null = null;

/**
 * Record this load of the signed-in app, once per page however often it is asked. Best effort: a
 * new Idempotency-Key, no retry, with keepalive so it still leaves if the page goes on, and never
 * throws. Only a 204 counts; anything else is logged by its status alone.
 */
export function recordAppOpened(): Promise<void> {
  once ??= send();
  return once;
}

async function send(): Promise<void> {
  if (appOpenedDeps.inDesktop()) {
    let shared = false;
    try {
      shared = (await appOpenedDeps.usageData()).shared === true;
    } catch {
      shared = false;
    }
    if (!shared) return;
  }
  let status = 0;
  try {
    await recordAppOpen(
      { "Idempotency-Key": idempotencyKey() },
      {
        keepalive: true,
        // A refusal asking for the hosted sign-in to be renewed starts no renewal here: the app's
        // own requests do that. This report is sent once, and the app goes on.
        renew: false,
        onResponse: (response) => {
          status = response.status;
        },
      },
    );
  } catch (error) {
    if (error instanceof ClientError) status = error.status;
    if (status) console.warn(NOT_RECORDED, status);
    else console.warn("The app opening could not be recorded.");
    return;
  }
  if (status !== 204) console.warn(NOT_RECORDED, status);
}

const NOT_RECORDED = "The app opening was not recorded.";
