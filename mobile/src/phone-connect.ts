import * as WebBrowser from "expo-web-browser";
import { ApiError, ME, ORGANIZATION_ID } from "./api";
import {
  confirmConnection,
  connectApp,
  getConnection,
} from "./api/generated/connections/connections";
import { type ConnectSteps, confirmOrRead } from "./connect-app";
import { BROWSER_OPTIONS } from "./link-company";

/**
 * Connecting an account from the phone, with the steps that need one (src/connect-app.ts `connectAccount`): the
 * person's own connectApp, the system browser's sign-in session, and asking the app afterwards. One copy, for
 * Connections (app/connections.tsx), where an app is added and connected in one press, and an app's own screen
 * (app/connection.tsx).
 */

/** Whether the person's account is connected, after the app's sign-in: src/connect-app.ts `confirmOrRead`. */
export function confirmed(appId: string) {
  return confirmOrRead(appId, {
    confirm: (id) => confirmConnection(ORGANIZATION_ID, ME, id),
    read: async (id) => {
      try {
        await getConnection(ORGANIZATION_ID, ME, id);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return false;
        throw error;
      }
    },
    // An app whose sign-in OpenBot keeps itself: "That app doesn't connect this way."
    nothingToConfirm: (error) =>
      error instanceof ApiError && error.status === 400,
  });
}

/** The steps `connectAccount` takes on a phone. */
export const PHONE_CONNECT: ConnectSteps = {
  start: (id, body) => connectApp(ORGANIZATION_ID, ME, id, body),
  open: (url, returnTo) =>
    WebBrowser.openAuthSessionAsync(url, returnTo, BROWSER_OPTIONS),
  confirm: confirmed,
};
