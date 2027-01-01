/**
 * Moving this phone to another OpenBot, from the sign-in screen: what it holds of the one it leaves goes first, then
 * the choice is kept and the app starts over on it (./chosen-server.ts).
 */
import { reloadAppAsync } from "expo";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { getGetDeploymentUrl } from "./api/generated/organization-settings/organization-settings";
import { DEPLOYMENT_ORGANIZATION_ID } from "./api/request";
import { authClient } from "./auth";
import { builtForUrl, keepChoice, serverUrl } from "./chosen-server";
import { forgetKeptAnswers } from "./kept-answers";
import { clientHeaders, RELEASE } from "./release";
import { findServer, typedServer } from "./server-address";

/**
 * Nothing of the OpenBot being left stays: a sign-in it couldn't be asked about, its notifications (those shown, one
 * just tapped, and any it would still send: the phone lets its push token go, and gets one again when somebody turns
 * notifications on), and the answers and pictures the phone kept. None of these may stop the move.
 */
async function leaveServer(): Promise<void> {
  await authClient.leave();
  await Notifications.dismissAllNotificationsAsync().catch(() => {});
  try {
    Notifications.clearLastNotificationResponse();
  } catch {
    // Not on this phone: there is none to clear.
  }
  await Notifications.unregisterForNotificationsAsync().catch(() => {});
  forgetKeptAnswers();
}

/** Talk to the OpenBot at `origin` from now on. The app starts over, so nothing after this runs. */
async function moveTo(origin: string): Promise<void> {
  if (origin === serverUrl) return;
  await leaveServer();
  await keepChoice(origin);
  await reloadAppAsync("Another OpenBot was chosen");
}

/**
 * Check the address somebody typed and move to the OpenBot there. Throws a ServerAddressError in the person's words
 * when it can't be used, and nothing changes. Resolves only when the phone is already on that OpenBot.
 */
export async function moveToServerAt(typed: string): Promise<void> {
  const asked = typedServer(typed, __DEV__);
  // The app was built for that one: it needs no checking, and is where the app goes back to whatever it answers.
  if (asked === builtForUrl) return moveTo(asked);
  await moveTo(
    await findServer(asked, {
      deploymentPath: getGetDeploymentUrl(DEPLOYMENT_ORGANIZATION_ID),
      development: __DEV__,
      release: RELEASE,
      headers: clientHeaders(),
      offline: async () =>
        (await Network.getNetworkStateAsync()).isConnected === false,
    }),
  );
}

/** Back to the OpenBot the app was built for. */
export const moveToBuiltForServer = () => moveTo(builtForUrl);
