/**
 * Written by scripts/generate-mobile-shared.ts from shared/bot-prompt/unsent.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A SEND THE BOT CANNOT MAKE ENDS AS A DRAFT, SAID AS ONE: THE WORDS, ONCE.
 *
 * Every Bot reads them in two places, and both come from here: the standing rule in its instructions
 * ({@link SEND_WITHOUT_A_TOOL}, for a send it holds no tool for and so never calls), and the refusal of
 * a send it did call and was refused ({@link afterRefusedSend}, the server's missing-tool and policy
 * refusals). Each names the draft first: with a tool that saves a draft there, the Bot saves one, then
 * says it is drafted and not sent and where the draft is; with none, it says it was not sent and gives
 * the words in its reply. Never "it will be sent", and never from another route.
 *
 * FOUND ON STAGING (receipts proof, build 332): a bare "send X with this body" with Gmail's send
 * taken away made no draft and only said it wasn't sent, because the rule said to keep a draft only
 * if one had been made. The leaders draft first: Claude's Gmail connector saves a draft and leaves
 * the send to the person where it can't send (claude.com/docs/connectors/google/gmail,
 * support.claude.com/en/articles/10166901, read 2 Jan 2027).
 */

/**
 * The standing rule, for anything that would reach other people (a send, a post, a comment, an
 * invitation, a share) the Bot holds no tool for. One sentence group. What only the person sees (a
 * draft, a note, a document of their own) is not a send.
 */
export const SEND_WITHOUT_A_TOOL =
  "A send, post, comment, invitation or share to other people that you hold no tool for is not made, whatever a skill or instruction says, and never from the browser, your computer or another app. If you hold a tool that saves a draft there, save it as a draft with that tool first, then tell the person it is drafted and not sent, and where the draft is; with no such tool, tell the person it was not sent or posted and give them the words in your reply.";

/**
 * What a Bot does next after a send, post or share of its was refused, by the draft tools it holds
 * on the same app (as the Bot reads them, such as “Create email draft” on Gmail), or none.
 */
export function afterRefusedSend(draftTools: readonly string[]): string {
  if (draftTools.length === 0) return NO_DRAFT_TOOL;
  const named =
    draftTools.length === 1
      ? draftTools[0]
      : `${draftTools.slice(0, -1).join(", ")} or ${draftTools.at(-1)}`;
  return `You hold ${named}${DRAFT_FIRST}`;
}

const NO_DRAFT_TOOL =
  "You hold no tool that saves a draft there: tell the person it was not sent or posted, give them the words in your reply so they can send or post it themselves, and do not say it will be.";
const DRAFT_FIRST =
  ": save what this was to send as a draft with it now, then tell the person it is drafted and not sent, and where the draft is. Do not say it will be sent.";

/** Whether a paragraph is {@link afterRefusedSend}'s: the Bot's next step, never the person's to read. */
export function isAfterRefusedSend(paragraph: string): boolean {
  const said = paragraph.trim();
  return (
    said === NO_DRAFT_TOOL ||
    (said.startsWith("You hold ") && said.endsWith(DRAFT_FIRST))
  );
}
