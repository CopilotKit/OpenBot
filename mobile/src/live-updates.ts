/**
 * The phone kept up to date as things change, in place of reading every screen again every few seconds: the
 * conversation events socket (./conversation-events.ts) with the app's sign-in and React Native's WebSocket, and what
 * each message reads again of what the phone holds (./query-client.ts, keys in ./queries.ts).
 *
 * - A conversation's activity reads again the lists of conversations, and that conversation.
 * - `dataChanged` reads again the kinds it names: approvals, needsYou, routines, bots (only that Bot's, and the
 *   lists, when it names one), activity, what a Bot is doing for the person (only that Bot's, when it names one), and
 *   computers (only that Bot's, when it names one). A kind this app doesn't know is ignored.
 * - The socket opening, and a resync, read again everything the screens show: nothing was said meanwhile.
 * - The person working in another organization drops everything held, and opens the socket in the new one.
 */
import { AppState } from "react-native";
import {
  onOrganizationMoved,
  organizationAddress,
  organizationChoices,
} from "./api";
import { authClient, serverUrl } from "./auth";
import {
  EVENTS_PATH,
  type EventsSocket,
  watchEvents,
} from "./conversation-events";
import { IN_NO_ORGANIZATION } from "./organization";
import { KINDS } from "./queries";
import { forgetOrganization, readAgain, readAllAgain } from "./query-client";
import { clientHeaders } from "./release";

/** React Native's WebSocket takes headers as a third argument: how the access token reaches the upgrade. */
const NativeSocket = WebSocket as unknown as new (
  url: string,
  protocols: null,
  options: { headers: Record<string, string> },
) => EventsSocket;

/** A read this close before the socket opened is as fresh as the socket: the server's answer and its first word cross. */
const OPENING_MS = 2_000;

/** Keep the phone up to date for whoever is signed in, until the returned stop. */
export function startLiveUpdates(): () => void {
  const watch = watchEvents(
    {
      onOpened(openedAt) {
        readAllAgain({ since: openedAt - OPENING_MS });
      },
      onResync() {
        readAllAgain({ evenUnderway: true });
      },
      onUnavailable() {
        readAllAgain();
      },
      onActivity(activity) {
        readAgain(
          [...KINDS.conversations, "list"],
          [...KINDS.conversations, "all"],
          [...KINDS.conversations, activity.channelId],
        );
      },
      onDataChanged({ changed, botId }) {
        for (const kind of changed) {
          if (kind === "bots" && botId)
            readAgain(
              [...KINDS.bots, botId],
              [...KINDS.bots, "all"],
              [...KINDS.bots, "hidden"],
            );
          else if (kind === "activity" && botId)
            readAgain([...KINDS.activity, botId]);
          else if (kind === "computers" && botId)
            readAgain([...KINDS.computers, botId]);
          else if (kind in KINDS && kind !== "conversations")
            readAgain(KINDS[kind as keyof typeof KINDS]);
        }
      },
    },
    {
      async address() {
        try {
          const [path, { currentId }] = await Promise.all([
            organizationAddress(EVENTS_PATH),
            organizationChoices(),
          ]);
          return { path, organizationId: currentId };
        } catch (error) {
          // In no organization: there is nothing to hear until they are in one.
          if (error instanceof Error && error.message === IN_NO_ORGANIZATION)
            return null;
          throw error;
        }
      },
      open: (url, headers) => new NativeSocket(url, null, { headers }),
      accessToken: () => authClient.getAccessToken(),
      clientHeaders,
      server: serverUrl,
      inFront: () => AppState.currentState === "active",
      // Only the background takes it away: iOS is briefly "inactive" for an alert or the app switcher.
      onInFront(listener) {
        const subscription = AppState.addEventListener("change", (state) => {
          if (state === "active") listener(true);
          else if (state === "background") listener(false);
        });
        return () => subscription.remove();
      },
    },
  );
  const leaveMoves = onOrganizationMoved(() => {
    void forgetOrganization();
    watch.restart();
  });
  return () => {
    leaveMoves();
    watch.stop();
  };
}
