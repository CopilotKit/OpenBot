/**
 * Written by scripts/generate-mobile-shared.ts from shared/approval-choices.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The answers a person gives an approval, in the words every surface shows them: the card in a
 * conversation, the Needs you board, its menu, Activity, and OpenBot Mobile (a word-for-word copy,
 * scripts/generate-mobile-shared.ts).
 *
 * EACH ANSWER NAMES HOW FAR IT REACHES, AND THAT IS WHAT THE SERVER SAVES. `reach` is the scope the
 * server keeps the answer under (the API's `ApprovalDecision`, api/openapi.yaml): Allow once is this one
 * action; Allow for this conversation is a grant on the conversation; Always allow is a rule of the
 * person's own under this Bot, this action (or, in their own browser, this site) and this account,
 * in any conversation. Another Bot still asks. The label says the same reach, so nobody reads an
 * answer as wider or narrower than what is saved. "Always allow here" read as this conversation or
 * this page, when it was this Bot everywhere.
 *
 * As the leaders do: Claude Code's "Yes, and don't ask again for: npm test *" names the command it
 * saves, Claude in Chrome's "Always allow actions on this site" names the site, and a rule saved from
 * a prompt "covers only what its option named" (code.claude.com/docs/en/permissions).
 *
 * Imports nothing, so OpenBot Mobile's copy is this file word for word.
 */

/** What a person answers an approval with: the API's `ApprovalDecision`. */
export type ApprovalChoice =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";

/** How far an answer reaches, as the server saves it. */
export type ApprovalReach =
  /** This one action, and nothing after it. */
  | "this_action"
  /** The same action again, in this conversation only. */
  | "this_conversation"
  /** The same action again, for this Bot only, in any conversation. */
  | "this_bot"
  /** Nothing is allowed. */
  | "none";

export type ApprovalChoiceWords = {
  /** The button or menu item. */
  label: string;
  /** The line under it on the card. */
  description: string;
  /** What the answered card and its line say. */
  done: string;
  reach: ApprovalReach;
};

export const APPROVAL_CHOICES: Readonly<
  Record<ApprovalChoice, ApprovalChoiceWords>
> = {
  allow_once: {
    label: "Allow once",
    description: "The Bot does it this time. You're asked again next time.",
    done: "Allowed once",
    reach: "this_action",
  },
  allow_conversation: {
    label: "Allow for this conversation",
    description:
      "The Bot does it now, and again in this conversation without asking.",
    done: "Allowed for this conversation",
    reach: "this_conversation",
  },
  allow_always: {
    label: "Always allow for this Bot",
    description:
      "This Bot does it now, and from now on in any conversation without asking. Other Bots still ask.",
    done: "Always allowed for this Bot",
    reach: "this_bot",
  },
  deny: {
    label: "Deny",
    description: "The Bot doesn't do it, and is told you said no.",
    done: "Denied",
    reach: "none",
  },
  handled: {
    label: "I did it myself",
    description: "You've done it, so the Bot carries on from there.",
    done: "Done by you",
    reach: "none",
  },
};

/** Whether an approval is for turning Skip approvals on (`manage_approval_rules`, `skip_approvals`). */
function turnsOnSkipApprovals(action?: {
  toolRef: string;
  args?: unknown;
}): boolean {
  if (action?.toolRef !== "openbot-settings/manage_approval_rules")
    return false;
  const args = action.args as
    | { action?: unknown; skip?: { on?: unknown } | null }
    | null
    | undefined;
  return args?.action === "skip_approvals" && args.skip?.on === true;
}

/**
 * An answer's words on one card. Allowing Skip approvals once is the end of being asked, so that card
 * says how long it lasts, never "You're asked again next time". On a card for a link the Bot found,
 * where the server names its website (`policy.site`), "Allow for this conversation" is that website's,
 * so it says so: Cowork's "Allow all for this website"
 * (claude.com/docs/cowork/guide/web-links.md).
 */
export function choiceWords(
  choice: ApprovalChoice,
  site?: string,
  action?: { toolRef: string; args?: unknown },
): ApprovalChoiceWords {
  if (choice === "allow_once" && turnsOnSkipApprovals(action))
    return {
      ...APPROVAL_CHOICES.allow_once,
      description:
        "Skip approvals turns on, and stays on until you turn it off.",
    };
  const host = site?.trim();
  if (choice === "allow_conversation" && host)
    return {
      label: "Allow all for this website",
      description: `The Bot opens this link now, and links to ${host} again in this conversation without asking. Other websites still ask.`,
      done: `Allowed ${host} for this conversation`,
      reach: "this_conversation",
    };
  return APPROVAL_CHOICES[choice];
}

/**
 * What an answered approval says, naming the Bot an Always allow was given to where its name is
 * known: "Always allowed for Research Bot". A conversation can hold more than one Bot, so "this Bot"
 * is only the fallback. A website allowed for the conversation names the website.
 */
export function answeredWords(
  choice: ApprovalChoice,
  botName?: string,
  site?: string,
): string {
  const name = botName?.trim();
  return choice === "allow_always" && name
    ? `Always allowed for ${name}`
    : choiceWords(choice, site).done;
}
