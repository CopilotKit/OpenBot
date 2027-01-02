import {
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENT_TOOL,
  ARTIFACT_COMMENTS_READ_TOOL,
} from "@openbot/shared/artifacts/comment-tools";
import { isBotAdminSettingsRef } from "@openbot/shared/bot-admin-tools";
import { OFFER_CHECK_IN_TOOL } from "@openbot/shared/check-in-offer";
import { SHOW_APP_ACCESS_TOOL } from "@openbot/shared/connect-prompt";
import {
  CONNECTOR_RESULT_KINDS,
  resultCardRef,
} from "@openbot/shared/connector-results";
import {
  DRAWN_CARDS_HEADER,
  drawnCardsValue,
  DRAWN_CARDS_PROP as SHARED_DRAWN_CARDS_PROP,
} from "@openbot/shared/drawn-cards";
import { GENERATE_IMAGE_TOOL } from "@openbot/shared/generate-image";
import {
  DELEGATE_TOOL,
  EARLY_WHICH_JOB_TOOL,
  FOLLOW_UP_TOOL,
  LINK_TOOL,
  REACT_TOOL,
  STOP_TOOL,
  WHICH_JOB_TOOL,
} from "@openbot/shared/orchestration";
import { SEND_FILE_CONTENTS_TOOL } from "@openbot/shared/send-file";
import type { QueryClient } from "@tanstack/react-query";
// The cards' names only: the cards themselves load where one is drawn (carded-names.ts).
import {
  cardedToolRefs,
  LICENCE_CARDED_TOOLS,
  SETTINGS_REF_PREFIX,
} from "@/components/settings-tools/carded-names";
import {
  botAdminQueryOptions,
  deploymentCapabilitiesQueryOptions,
  redesignQueryOptions,
} from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import { LOOK_CARD_TOOL } from "./look-card-tool";
import { MEMORY_TOOLS } from "./memory-tool";
import { MORNING_BRIEF_TOOL } from "./morning-brief-tool";
import { SUGGEST_NEXT_STEP_TOOL } from "./next-step-tool";

/**
 * THE CARDS THIS APP DRAWS, SAID TO THE SERVER ON EVERY RUN.
 *
 * A tool's result often speaks of the card the person sees ("the card in front of the person offers
 * Connect and allow"). That is true only where the app draws that card, and a Bot that points at a
 * card the person can't see leaves them asking "Where's the card?" (found in dogfooding, OpenBot
 * Cloud 1.2.14). So the app says which cards it draws, in the run's `forwardedProps`, as MCP Apps has
 * a host declare its UI support and A2UI has a client send the components it renders. The server says
 * no card is shown after a result whose card the run didn't declare, which is what Slack, Teams, a
 * phone and any other AG-UI app get by saying nothing.
 *
 * `tools` is every server tool whose result this app draws as a card: by name, as its renderer is
 * registered (`useRenderTool`), or by ref, for the settings and Routines cards. `appAccess` is the
 * card an app's refusal or `show_app_access` carries (`AppAccessCard`), drawn whichever tool answered
 * with it. A test holds the list to the renderers the app registers, and holds every card it names in
 * view once its turn has answered (`tests/drawn-cards.test.ts`). A Bot's plan is left out: it folds
 * with the work once the answer is in, and its result never speaks of a card.
 */

/** The key in a run's `forwardedProps`. Declared on the server too (`DRAWN_CARDS_PROP`). */
export const DRAWN_CARDS_PROP = SHARED_DRAWN_CARDS_PROP;

/** Server tools whose result this app draws as a card, by the name its renderer is registered under. */
export const DRAWN_TOOL_CARDS: readonly string[] = [
  SHOW_APP_ACCESS_TOOL,
  OFFER_CHECK_IN_TOOL,
  "ask_person",
  "message_bot",
  DELEGATE_TOOL,
  REACT_TOOL,
  LINK_TOOL,
  FOLLOW_UP_TOOL,
  STOP_TOOL,
  WHICH_JOB_TOOL,
  EARLY_WHICH_JOB_TOOL,
  SEND_FILE_CONTENTS_TOOL,
  GENERATE_IMAGE_TOOL,
  ARTIFACT_COMMENTS_READ_TOOL,
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENT_TOOL,
  LOOK_CARD_TOOL,
  MORNING_BRIEF_TOOL,
  SUGGEST_NEXT_STEP_TOOL,
  ...MEMORY_TOOLS,
];

/**
 * The kinds of app answer this app draws as a card of its own (`ConnectorResultCards`), whichever app
 * answered: a calendar's events, emails, messages, files, pages, tasks, contacts. Every kind has its
 * card (`CONNECTOR_CARDS`), so every kind is declared.
 */
export const RESULT_CARDS: readonly string[] =
  CONNECTOR_RESULT_KINDS.map(resultCardRef);

/** What the server offers here that changes which cards a run declares. */
export type OfferedHere = {
  /** Bot Admin is offered (`useBotAdmin`): its tools' cards are declared, and only then. */
  botAdmin: boolean;
  /** The company has a license of its own here (`licenceStatus`): likewise its tools' cards. */
  licence: boolean;
  /** The new design is offered (`useRedesign`): likewise the cards of its own tools. */
  redesign: boolean;
};

/**
 * Settings tools that exist only in the new design, by name: arranging the Bot rail has no place in
 * today's sidebar, and searching connectors by what they do is the new design's Add connector. Their
 * cards are declared only where the new design is on.
 */
export const REDESIGN_SETTINGS_TOOLS: ReadonlySet<string> = new Set([
  "arrange_my_bots",
  "find_connectors",
]);

/**
 * THE CARDS OF TOOLS THE SERVER OFFERS ONLY IN SOME PLACES, each group with its cards and where it is
 * offered, as this page last read it: no while the answer is on its way. A group whose tools the
 * server doesn't offer everywhere goes here, and `OfferedHere` then makes every place that declares
 * cards say whether it is offered.
 */
const ONLY_WHERE_OFFERED: {
  [group in keyof OfferedHere]: {
    holds: (ref: string) => boolean;
    offered: (queryClient: QueryClient) => boolean;
  };
} = {
  botAdmin: {
    holds: isBotAdminSettingsRef,
    offered: (queryClient) =>
      queryClient.getQueryData(botAdminQueryOptions().queryKey) === true,
  },
  licence: {
    holds: (ref) =>
      ref.startsWith(SETTINGS_REF_PREFIX) &&
      LICENCE_CARDED_TOOLS.includes(ref.slice(SETTINGS_REF_PREFIX.length)),
    // Read before any signed-in screen is drawn (routes/_authed.tsx), so a first message knows it.
    offered: (queryClient) =>
      queryClient.getQueryData(deploymentCapabilitiesQueryOptions().queryKey)
        ?.licenceStatus === true,
  },
  redesign: {
    holds: (ref) =>
      ref.startsWith(SETTINGS_REF_PREFIX) &&
      REDESIGN_SETTINGS_TOOLS.has(ref.slice(SETTINGS_REF_PREFIX.length)),
    offered: (queryClient) =>
      queryClient.getQueryData(redesignQueryOptions().queryKey) === true,
  },
};

const GROUPS = Object.keys(ONLY_WHERE_OFFERED) as (keyof OfferedHere)[];

/**
 * What every run this app starts declares: the cards above, and the app-access card.
 *
 * A CARD ONLY WHERE ITS TOOL IS OFFERED. The declaration goes to the Bot in every run's
 * `forwardedProps`, so a card for a tool the server never offers here changes what every Bot is sent
 * for nothing. FOUND IN THE END-TO-END TEST, TWICE: Bot Admin's 20 cards (17 Dec 2026), 788 bytes
 * more to a stock AG-UI agent on each message where Bot Admin is off, and the license's two (22 Dec
 * 2026), 68 bytes more where OpenBot has no license of its own. Where none is offered, the
 * declaration names only the cards of tools offered to everyone, byte for byte
 * (`tests/drawn-cards.test.ts`, against the cards the app draws less each group above). An MCP client likewise declares only the capabilities it has, on every request
 * (modelcontextprotocol.io/seps/2575-stateless-mcp, revision 2026-07-28).
 */
export function drawnCards(offered: OfferedHere): {
  tools: string[];
  appAccess: true;
} {
  const settings = cardedToolRefs().filter((ref) =>
    GROUPS.every(
      (group) => offered[group] || !ONLY_WHERE_OFFERED[group].holds(ref),
    ),
  );
  return {
    tools: [...new Set([...DRAWN_TOOL_CARDS, ...settings, ...RESULT_CARDS])],
    appAccess: true,
  };
}

/**
 * The same declaration, for a request that asks the server to start a turn: a group conversation's
 * message (sendConversationMessage) and Continue (carryOnConversation). The server starts those
 * turns, so without it they were told no card is shown, though this app draws every one of them.
 * A group's cards only where it is offered, as on a run.
 *
 * Not when embedded: the page then talks to an OpenBot on another origin, which may be older and
 * would refuse a header its CORS doesn't list, as `OpenBot-Time-Zone` isn't sent there either. Its
 * turns are then told no card is shown, as before.
 */
export function drawnCardsHeaders(
  queryClient: QueryClient,
): Record<string, string> {
  if (embedConfig()) return {};
  return {
    [DRAWN_CARDS_HEADER]: drawnCardsValue(
      drawnCards({
        botAdmin: ONLY_WHERE_OFFERED.botAdmin.offered(queryClient),
        licence: ONLY_WHERE_OFFERED.licence.offered(queryClient),
        redesign: ONLY_WHERE_OFFERED.redesign.offered(queryClient),
      }),
    ),
  };
}
