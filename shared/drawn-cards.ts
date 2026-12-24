/**
 * Which of a Bot's results an app draws as cards, said to the server on the turns it starts.
 *
 * A tool's result often speaks of the card the person sees ("the card in front of the person offers
 * Connect and allow"). That is true only where the app draws that card, so every app says which it
 * draws, as MCP Apps has a host declare its UI support and A2UI has a client send the components it
 * renders, and the server tells the Bot no card is shown after a result whose card the app didn't
 * declare. A run the web app starts says it in its `forwardedProps` (`DRAWN_CARDS_PROP`); a turn an
 * app asks the server to start, by sending a message (sendConversationMessage) or carrying a
 * conversation on (carryOnConversation), says it in this header. Documented in api/openapi/common.yaml.
 */

/** The `forwardedProps` key a run names the cards its app draws under. */
export const DRAWN_CARDS_PROP = "openbotCards";

/**
 * The request header an app names the cards it draws in, on the requests that start a turn: the same
 * JSON object as `DRAWN_CARDS_PROP`. A header and not a body field, because those request bodies
 * refuse a field they don't know, where a server from before this ignores a header.
 */
export const DRAWN_CARDS_HEADER = "OpenBot-Cards";

/** What an app draws: each tool whose result is a card, by name or ref, and the app-access card. */
export type DrawnCards = { tools: readonly string[]; appAccess: boolean };

/** A declaration as the header's value. */
export function drawnCardsValue(cards: DrawnCards): string {
  return JSON.stringify({
    tools: [...cards.tools],
    appAccess: cards.appAccess,
  });
}
