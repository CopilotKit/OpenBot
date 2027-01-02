/**
 * The OpenBot release this app was built from, and the header that names it on every request to OpenBot.
 *
 * It is the version in the repository's root package.json, which app.config.ts reads as the app is built into
 * `extra.openbotRelease`. Expo's own app version is a store number and says nothing about which OpenBot this is.
 */
import Constants from "expo-constants";
import { CLIENT_HEADER, clientToken, isVersion } from "./client-version";
import { DRAWN_CARDS_HEADER, PHONE_DRAWN_CARDS_VALUE } from "./drawn-cards";
import { deviceTimeZone } from "./shared-copy/tool-name";

const built = (Constants.expoConfig?.extra as { openbotRelease?: unknown })
  ?.openbotRelease;

/** Undefined only for a build whose config was not read from this repository; such a build names no release. */
export const RELEASE: string | undefined = isVersion(built) ? built : undefined;

/**
 * The header an app lists the newer answers it understands in, and the ones this app does: lowercase tokens
 * separated by spaces. A server sends a newer shape of an answer only to a request that names its token, so an
 * app never gets one it can't read (api/openapi/common.yaml). Copies of shared/client-capabilities.ts, which the
 * phone, a package of its own, doesn't import; tests/client-capabilities.test.ts holds them to it.
 *
 * - `conversation-work-turn`: a conversation's work names the person's own turn the server is carrying on, so a
 *   conversation reads as working from the moment the Bot starts on what was sent until it has answered
 *   (app/conversation.tsx), as the web app's does.
 * - `shared-conversations`: the phone opens a shared conversation as one (src/shared-conversation/), so the server
 *   lists them, one-Bot ones included, and marks them. The screens still show one as shared only to a person the
 *   server offers them to (`deployment.sharedConversations`); to anyone else it opens as a plain group, as the web
 *   app's does.
 * - `browser-ticket`: the phone can open the browser with a one-time ticket, so an app's sign-in is finished there
 *   with no second sign-in to OpenBot (src/connect-browser.ts). Only some phones can, so it isn't in this list:
 *   src/sign-in-browser.ts, which opens the browser, adds it on those.
 */
export const CAPABILITIES_HEADER = "OpenBot-Capabilities";
export const CAPABILITIES: string[] = [
  "conversation-work-turn",
  "shared-conversations",
];

/**
 * The header the phone's IANA zone is named in on every request, so a person who only uses the phone app has
 * their zone kept, and their morning brief comes at 8:00 their time (shared/person-time-zone.ts
 * `TIME_ZONE_HEADER`, which the phone doesn't import; tests/client-capabilities.test.ts holds the copy to it).
 */
export const TIME_ZONE_HEADER = "OpenBot-Time-Zone";

/**
 * `OpenBot-Client: mobile/<release>`, `OpenBot-Capabilities`, `OpenBot-Time-Zone` and `OpenBot-Cards`, for every
 * request this app sends to OpenBot. The cards matter only on a request that starts a Bot's turn (sending a message,
 * Continue), and are short enough to send on every one, so no request that starts a turn can leave them out.
 */
export function clientHeaders(): Record<string, string> {
  const zone = deviceTimeZone();
  return {
    ...(RELEASE ? { [CLIENT_HEADER]: clientToken("mobile", RELEASE) } : {}),
    [CAPABILITIES_HEADER]: CAPABILITIES.join(" "),
    ...(zone ? { [TIME_ZONE_HEADER]: zone } : {}),
    [DRAWN_CARDS_HEADER]: PHONE_DRAWN_CARDS_VALUE,
  };
}
