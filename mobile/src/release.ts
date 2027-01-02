/**
 * The OpenBot release this app was built from, and the header that names it on every request to OpenBot.
 *
 * It is the version in the repository's root package.json, which app.config.ts reads as the app is built into
 * `extra.openbotRelease`. Expo's own app version is a store number and says nothing about which OpenBot this is.
 */
import Constants from "expo-constants";
import { CLIENT_HEADER, clientToken, isVersion } from "./client-version";
import { DRAWN_CARDS_HEADER, PHONE_DRAWN_CARDS_VALUE } from "./drawn-cards";
import {
  CAPABILITIES_HEADER,
  deviceTimeZone,
  TIME_ZONE_HEADER,
} from "./shared-copy/tool-name";

const built = (Constants.expoConfig?.extra as { openbotRelease?: unknown })
  ?.openbotRelease;

/** Undefined only for a build whose config was not read from this repository; such a build names no release. */
export const RELEASE: string | undefined = isVersion(built) ? built : undefined;

/**
 * The newer answers this app understands, listed in `CAPABILITIES_HEADER` (shared/client-capabilities.ts, generated
 * into ./shared-copy/tool-name.js): lowercase tokens separated by spaces. A server sends a newer shape of an answer
 * only to a request that names its token, so an app never gets one it can't read (api/openapi/common.yaml). The
 * tokens are this app's own; tests/client-capabilities.test.ts holds each to one the server knows.
 *
 * - `conversation-work-turn`: a conversation's work names the person's own turn the server is carrying on, so a
 *   conversation reads as working from the moment the Bot starts on what was sent until it has answered
 *   (app/conversation.tsx), as the web app's does.
 * - `shared-conversations`: the phone opens a shared conversation as one (src/shared-conversation/), so the server
 *   lists them, one-Bot ones included, and marks them. The screens still show one as shared only to a person the
 *   server offers them to (`deployment.sharedConversations`); to anyone else it opens as a plain group, as the web
 *   app's does.
 * - `request-held`: a message that only agrees, sent while a request waits on the person, is held for it and never
 *   sent; the words stay in the box and the dock brings the request forward (src/dock/held-for.ts).
 */
export const CAPABILITIES: readonly string[] = [
  "conversation-work-turn",
  "shared-conversations",
  "request-held",
];

/**
 * `OpenBot-Client: mobile/<release>`, `OpenBot-Capabilities`, `OpenBot-Time-Zone` and `OpenBot-Cards`, for every
 * request this app sends to OpenBot. The zone (`TIME_ZONE_HEADER`, shared/person-time-zone.ts) is the phone's IANA
 * zone, so a person who only uses the phone app has their zone kept, and their morning brief comes at 8:00 their
 * time. The cards matter only on a request that starts a Bot's turn (sending a message, Continue), and are short
 * enough to send on every one, so no request that starts a turn can leave them out.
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
