/**
 * Whether an approval may be answered with a standing answer: "Always allow for this Bot", or "Allow for
 * this conversation".
 *
 * OPEN BY DEFAULT. Deleting, sending, sharing, posting, paying and changing account settings ask
 * (the server), and the person can allow each of them once, for the conversation,
 * or always, as they can anything else that asks. An admin closes a kind of action for everybody
 * (Admin → Approvals); then it asks every time and only Allow once and Deny stay (`closed`).
 *
 * Not one a task started from a check-in raised: those ask before every change whatever the
 * person's rules say (`TASK_ASKS` in the server), so a standing answer saved from
 * one would be ignored the next time and only mislead.
 *
 * Not a hand-off: the person does that themselves, so there is nothing for the Bot to be allowed.
 *
 * ONE DECLARATION, READ FROM BOTH SIDES, so the two cannot drift apart. The server refuses such an
 * answer (the server) and leaves the button off a chat card
 * (the server); the browser draws its approval cards from the same answer
 * (app/src/components/approvals).
 */
export function offersStandingRule(action: {
  policy?: { source: string; behaviour?: string; closed?: boolean } | undefined;
}): boolean {
  const policy = action.policy;
  return (
    policy?.source !== "task" &&
    policy?.closed !== true &&
    policy?.behaviour !== "hand_off"
  );
}

/**
 * The standing answers beside Allow once and Deny, in order, worked out from `action.policy`: what a
 * card offers from a server from before `allowedDecisions` (`offeredChoices`, below).
 *
 * A LINK THE BOT FOUND IS ALLOWED BY ITS WEBSITE, NEVER AS THE WHOLE FETCH TOOL. Its card offers
 * "Allow all for this website" (the API's `allow_conversation`, which the server keeps for that
 * website in this conversation) where the server names one (`policy.site`), and never Always allow,
 * which the server refuses on it. As Cowork's link prompt does: Allow once, Allow all for this
 * website, or Deny (claude.com/docs/cowork/guide/web-links.md, read 15 Dec 2026). Before, its "Allow
 * for this conversation" allowed fetching every website, so one yes switched the link check off.
 */
export function standingChoices(action: {
  policy?:
    | { source: string; behaviour?: string; closed?: boolean; site?: string }
    | undefined;
}): ("allow_conversation" | "allow_always")[] {
  if (!offersStandingRule(action)) return [];
  if (action.policy?.source === "link")
    return action.policy.site ? ["allow_conversation"] : [];
  return ["allow_conversation", "allow_always"];
}

/** An answer a card may offer: the API's `ApprovalDecision`. */
export type OfferedChoice =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";
const CHOICES: readonly OfferedChoice[] = [
  "allow_once",
  "allow_conversation",
  "allow_always",
  "handled",
  "deny",
];
const known = (value: string): value is OfferedChoice =>
  (CHOICES as readonly string[]).includes(value);

/** The standing answers among a card's choices, in order. */
export const standingOf = (choices: readonly OfferedChoice[]) =>
  choices.filter(
    (choice): choice is "allow_conversation" | "allow_always" =>
      choice === "allow_conversation" || choice === "allow_always",
  );

/**
 * THE ANSWERS A CARD OFFERS, IN ORDER: THE SERVER'S OWN LIST. Every approval names the answers the
 * server takes on it (`allowedDecisions`), from the same rule it refuses by, so a card offers exactly
 * those, whatever rule the server gained after this app was built. A card for a link a Bot found
 * offered Always allow, and choosing it was refused in red (dogfooding, 18 Dec 2026): each app worked
 * its choices out for itself, and one older than the server's rule offered what it refused. As Claude
 * Code offers "don't ask again" only where it can be granted (code.claude.com/docs/en/permissions).
 *
 * A value this app doesn't know is left off. From a server from before the list, the answers are
 * worked out from `action.policy`, as before: a hand-off takes I did it myself and Deny; anything
 * else Allow once, the standing answers above, and Deny.
 */
export function offeredChoices(request: {
  allowedDecisions?: readonly string[] | undefined;
  action: {
    policy?:
      | { source: string; behaviour?: string; closed?: boolean; site?: string }
      | undefined;
  };
}): OfferedChoice[] {
  if (request.allowedDecisions) return request.allowedDecisions.filter(known);
  const { action } = request;
  if (action.policy?.behaviour === "hand_off") return ["handled", "deny"];
  return ["allow_once", ...standingChoices(action), "deny"];
}

/**
 * WHAT A SHARED CONVERSATION'S CARD OFFERS: allow once and deny at most, since an approval there
 * covers one action, and of those only what the server takes from this reader (`allowedDecisions`,
 * worked out per person). A member who may only read the conversation is offered deny alone, and a
 * member it isn't theirs to answer nothing. From a server from before the list, both, as before.
 */
export function sharedChoices(approval: {
  allowedDecisions?: readonly string[] | undefined;
}): ("allow_once" | "deny")[] {
  const takes = approval.allowedDecisions ?? ["allow_once", "deny"];
  return (["allow_once", "deny"] as const).filter((choice) =>
    takes.includes(choice),
  );
}
