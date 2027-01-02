/**
 * Every way a notification opens the app, in one place: a tap that started it (cold start: the system hands it over as
 * the last response) and a tap while it runs (the listener). Each goes through the same `openTap`, so what a
 * notification may open (./where-it-lives.ts, `openNotification`) can't differ by how the app was opened.
 *
 * The app has no universal links (app.config.ts names only its own `openbotmobile` scheme), and an `openbotmobile:`
 * link names no organization: a notification is the only way in that names one. A new way in that can name an
 * organization comes through here too.
 *
 * It imports nothing that needs a phone, so it is tested as it runs.
 */
import {
  type NotificationDestination,
  notificationDestination,
  notificationOrganization,
} from "./links";

/** One tap on a notification: its id, and the data the server put in it. */
export type Tap = { id: string; data: unknown };

/** Where taps come from: the one that started the app, if any, and those that come while it runs. */
export type TapSource = {
  last(): Tap | null;
  listen(on: (tap: Tap) => void): () => void;
};

/**
 * Opens each tap once, while somebody is signed in: the one that started the app first, then each as it comes. A tap
 * before sign-in waits: the system hands it over again as the last one once somebody is. Returns the way to stop.
 */
export function listenForTaps(
  source: TapSource,
  signedIn: boolean,
  handled: { current: string | null },
  openTap: (notification: {
    destination: NotificationDestination;
    organizationId: string | null;
  }) => void,
): () => void {
  const on = (tap: Tap) => {
    if (!signedIn || handled.current === tap.id) return;
    handled.current = tap.id;
    const destination = notificationDestination(tap.data);
    if (destination)
      openTap({
        destination,
        organizationId: notificationOrganization(tap.data),
      });
  };
  const last = source.last();
  if (last) on(last);
  return source.listen(on);
}
