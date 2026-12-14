import {
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENT_TOOL,
  ARTIFACT_COMMENTS_READ_TOOL,
} from "@openbot/shared/artifacts/comment-tools";
import { OFFER_CHECK_IN_TOOL } from "@openbot/shared/check-in-offer";
import { SHOW_APP_ACCESS_TOOL } from "@openbot/shared/connect-prompt";
import {
  DRAWN_CARDS_HEADER,
  drawnCardsValue,
  DRAWN_CARDS_PROP as SHARED_DRAWN_CARDS_PROP,
} from "@openbot/shared/drawn-cards";
import { GENERATE_IMAGE_TOOL } from "@openbot/shared/generate-image";
import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  LINK_TOOL,
  REACT_TOOL,
  STOP_TOOL,
} from "@openbot/shared/orchestration";
import { SEND_FILE_CONTENTS_TOOL } from "@openbot/shared/send-file";
import { drawnSettingsToolRefs } from "@/components/settings-tools/settings-tool-card";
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

/** What every run this app starts declares: the cards above, and the app-access card. */
export function drawnCards(): { tools: string[]; appAccess: true } {
  return {
    tools: [...new Set([...DRAWN_TOOL_CARDS, ...drawnSettingsToolRefs()])],
    appAccess: true,
  };
}

/**
 * The same declaration, for a request that asks the server to start a turn: a group conversation's
 * message (sendConversationMessage) and Carry on (carryOnConversation). The server starts those
 * turns, so without it they were told no card is shown, though this app draws every one of them.
 *
 * Not when embedded: the page then talks to an OpenBot on another origin, which may be older and
 * would refuse a header its CORS doesn't list, as `OpenBot-Time-Zone` isn't sent there either. Its
 * turns are then told no card is shown, as before.
 */
export function drawnCardsHeaders(): Record<string, string> {
  if (embedConfig()) return {};
  return { [DRAWN_CARDS_HEADER]: drawnCardsValue(drawnCards()) };
}
