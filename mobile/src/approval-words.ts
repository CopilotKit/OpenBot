/**
 * An approval in the words the person reads on the web: what the Bot wants to do, why it asks, what it would do
 * (a change's before, after and who it reaches, a share's words and files, a command, what an app's action sends),
 * and which answers it takes.
 *
 * The phone listed every approval as "general-assistant asks to use
 * openbot-settings/update_organization_settings" over its arguments as JSON (`{"settings":
 * {"proactiveDailyRuns": 22}}`), and offered "Always allow this scope" on a change the organization
 * set to ask every time, which the server refuses. Every rule here is the web's, read from the phone's generated copies
 * of shared/ (`bun run mobile:shared`): the phone is its own package and does not import shared/. Apart from the
 * screen so it is testable without React Native.
 */
import { APPROVAL_CHOICES, choiceWords } from "./shared-copy/approval-choices";
import {
  type ApprovalBodyShape,
  approvalBodyOf,
  approvalPhrase,
  settingsAsk,
  appName as sharedAppName,
  shareWords,
} from "./shared-copy/tool-name";

/** What an approval is about, as the API sends it. Only what is read here. */
export type ApprovalActionWords = {
  botId: string;
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
  account?: string;
  /** The screenshots it sends, drawn on its card (./approval-pictures.tsx). */
  pictures?: readonly { id: string }[];
  policy?: {
    source: string;
    behaviour?: string;
    reason?: string;
    closed?: boolean;
    /** A link the Bot found: the website "Allow all for this website" allows in this conversation. */
    site?: string;
  };
};

/*
 * EVERY APPROVAL IN THE WEB'S OWN WORDS. `approvalPhrase`, `shareWords` and `settingsAsk` come from the phone's written
 * copy of shared/tool-name.ts (`bun run mobile:shared`), never a list kept here: the phone kept one, and a tool added
 * after it was written (`manage_shared_conversation`, `manage_bot`, `share_bot`) read as its raw name, "manage shared
 * conversation on OpenBot settings", on the phone's approval card.
 */

/** OpenBot's own settings app (`SETTINGS_APP` on the server). */
const SETTINGS_APP = "openbot-settings";

/**
 * An app by its key, as a person says it: "composio-googlesheets" as "Google Sheets", "github" as
 * "GitHub". The web's one naming rule (shared/app-name.ts), from the phone's generated copy: this
 * kept a rule of its own and read "Github" where the web said "GitHub".
 */
export function appName(server: string): string {
  return sharedAppName(server);
}

/**
 * What the Bot asks to do, in the words every web card, Slack and Teams ping and Tasks line uses:
 * the phone's copy of `approvalPhrase` (shared/tool-name.ts), never a list of its own. "Change your
 * organization's settings", "send email on Gmail", "share private information with Sam Rivera's
 * Bot “Pipeline”". The line names the Bot first, so a command on its computer is "on its computer".
 *
 * FOUND IN DOGFOODING (18 Dec 2026): the phone kept its own copy, which knew settings, Routines and
 * an app's own tools, and named everything else by its raw ref on its raw scope. A Chief of Staff's
 * share with a colleague's Bot read "Chief of Staff wants to share private information on
 * handoff:1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si"; a folder read by its grant's id, a hand-off by the
 * tool's name.
 */
export function approvalAsk(action: ApprovalActionWords): string {
  return approvalPhrase(action);
}

/**
 * A saved rule's title, in the words its approval card used for the action it covers: "Send email
 * on Gmail", "Any action on Gmail". The list titled each rule by its stored ref
 * (`composio-gmail/GMAIL_SEND_EMAIL`). `place` says the title already names where the rule applies.
 * A pattern a person typed that matches several actions some other way is kept as they wrote it. A
 * copy of `ruleTitle` in shared/tool-name.ts, for the app's own tools.
 */
export function ruleTitle(rule: { toolRef: string; scope: string }): {
  title: string;
  place: boolean;
} {
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (rule.toolRef === "*") return { title: "Any action", place: false };
  if (rule.toolRef === "host/*")
    return { title: "Any action in your folders", place: false };
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.startsWith("host/")) {
    const app = ref.slice(0, slash);
    const tool = ref.slice(slash + 1);
    if (app.includes("*") || (tool !== "*" && tool.includes("*")))
      return { title: rule.toolRef, place: false };
    const named = rule.scope === "*" || rule.scope === app;
    if (tool === "*")
      return { title: `Any action on ${appName(app)}`, place: named };
    if (app === SETTINGS_APP) {
      const ask = settingsAsk(tool, undefined, undefined);
      if (ask) return { title: upper(ask), place: named };
    }
    return {
      title: upper(approvalAsk({ botId: "*", toolRef: ref, scope: app })),
      place: named,
    };
  }
  return { title: rule.toolRef, place: false };
}

/** The card's title: "General Assistant wants to change your organization's settings". */
export function approvalTitle(
  action: ApprovalActionWords,
  botName: string | undefined,
): string {
  return `${botName?.trim() || "Your Bot"} wants to ${approvalAsk(action)}`;
}

/**
 * Whether an approval may be answered "Always allow": not when the organization set its kind to ask
 * every time (`closed`), not for a check-in task's, not for a hand-off. A copy of shared/standing-rule.ts.
 */
export function offersStandingRule(action: ApprovalActionWords): boolean {
  const policy = action.policy;
  return (
    policy?.source !== "task" &&
    policy?.closed !== true &&
    policy?.behaviour !== "hand_off"
  );
}

/** The answers a request takes, as the web app's card offers them (app/src/components/approvals/inline-approval.tsx). */
export type PhoneDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";

/**
 * What each answer is called, what it does, and what the answered line says: the web app's words, from the phone's
 * copy of shared/approval-choices.ts, each naming how far it reaches as the server saves it.
 */
export const DECISION_WORDS: Record<
  PhoneDecision,
  { label: string; description: string; done: string }
> = APPROVAL_CHOICES;

export const DECISION_LABELS: Record<PhoneDecision, string> = {
  allow_once: DECISION_WORDS.allow_once.label,
  allow_conversation: DECISION_WORDS.allow_conversation.label,
  allow_always: DECISION_WORDS.allow_always.label,
  deny: DECISION_WORDS.deny.label,
  handled: DECISION_WORDS.handled.label,
};

/** A step the person is asked to do themselves, not to allow (`hand_off`). */
export function handsOff(action: ApprovalActionWords): boolean {
  return action.policy?.behaviour === "hand_off";
}

const PHONE_DECISIONS: readonly string[] = Object.keys(DECISION_LABELS);

/**
 * The answers offered, in order: exactly the ones the server takes on the request (`allowedDecisions`), as the web
 * card offers them (shared/standing-rule.ts `offeredChoices`, of which this is a copy). A link a Bot found offered
 * Always allow, which the server refused (dogfooding, 18 Dec 2026): the phone worked its answers out for itself, and a
 * build older than the server's rule offered what it refused. A value the phone doesn't know is left off. From a
 * server from before the list: for a hand-off, I did it myself and Don't do it; otherwise Allow once, the two
 * standing answers where the server takes them, and Deny.
 */
export function approvalChoices(
  action: ApprovalActionWords,
  allowedDecisions?: readonly string[],
): PhoneDecision[] {
  if (allowedDecisions)
    return allowedDecisions.filter((choice): choice is PhoneDecision =>
      PHONE_DECISIONS.includes(choice),
    );
  if (handsOff(action)) return ["handled", "deny"];
  return ["allow_once", ...standingChoices(action), "deny"];
}

/**
 * What a shared conversation's card offers: Allow once and Deny at most, since an approval there covers one action,
 * and of those only what the server takes from this reader (`allowedDecisions`, worked out per person). A member who
 * may only read the conversation is offered Deny alone. From a server from before the list, both. A copy of
 * shared/standing-rule.ts `sharedChoices`.
 */
export function sharedApprovalChoices(
  allowedDecisions?: readonly string[],
): ("allow_once" | "deny")[] {
  const takes = allowedDecisions ?? ["allow_once", "deny"];
  return (["allow_once", "deny"] as const).filter((choice) =>
    takes.includes(choice),
  );
}

/**
 * The standing answers a request takes beside Allow once and Deny. A link the Bot found is allowed by
 * its website, as "Allow all for this website", where the server names one, and never always. A copy
 * of shared/standing-rule.ts `standingChoices`.
 */
export function standingChoices(
  action: ApprovalActionWords,
): ("allow_conversation" | "allow_always")[] {
  if (!offersStandingRule(action)) return [];
  if (action.policy?.source === "link")
    return action.policy.site ? ["allow_conversation"] : [];
  return ["allow_conversation", "allow_always"];
}

/** An answer's name on this request: Deny reads "Don't do it" on a hand-off, as on the web app. */
export function decisionLabel(
  action: ApprovalActionWords,
  choice: PhoneDecision,
): string {
  return handsOff(action) && choice === "deny"
    ? "Don't do it"
    : choiceWords(choice, action.policy?.site).label;
}

/** What an answer does on this request: a link's website is named, as on the web card. */
export function decisionDescription(
  action: ApprovalActionWords,
  choice: PhoneDecision,
): string {
  return choiceWords(choice, action.policy?.site, action).description;
}

/**
 * Under the request's title, as the web card says it: for a share with another person's Bot, what it
 * shares, who reads it and why (shared/tool-name.ts `shareWords`); otherwise why it asks, or for a
 * hand-off that it is the person's to do.
 */
export function approvalCaption(
  action: ApprovalActionWords,
): string | undefined {
  return (
    shareWords(action)?.caption ??
    action.policy?.reason ??
    (handsOff(action) ? "This one is yours to do." : undefined)
  );
}

/** Whether a request is one to share something private with other people (`openbot/share_private_information`). */
export function isShare(action: ApprovalActionWords): boolean {
  return shareWords(action) !== undefined;
}

/**
 * The text a request to share something private would send, whole, as the web card shows it under
 * its sentence. Undefined for any other request, and for a share that carries no text.
 */
export function approvalShareText(
  action: ApprovalActionWords,
): string | undefined {
  return shareWords(action)?.text;
}

/** What a card shows for an approval: why it asks, the screenshots it would send, and its body. */
export type ApprovalCard<Picture extends { id: string } = { id: string }> = {
  /** Why it asks, or what a share with another person's Bot shares and with whom: said under the title. */
  caption?: string;
  /** The screenshots it would send, drawn first, as the web's card and dock draw them. */
  pictures: readonly Picture[];
  /**
   * Everything the web's card shows under its question, by the one rule every app reads (shared/approval-body.ts
   * `approvalBodyOf`): a change's summary, rows and who it reaches; a share's message, words and files; a command; an
   * app's action's lines and words; anything else's lines.
   */
  body: ApprovalBodyShape;
};

/**
 * What an approval's card shows, wherever the phone draws one (the dock, a chat, a shared conversation, Tasks and
 * Inbox), drawn by ./approval-lines.tsx.
 *
 * FOUND IN THE PHONE PARITY LIST (2 Jan 2027): a share that carries a file showed only its words here, while the
 * web's card drew the file, so the person allowed a file they never saw. This card was a copy of the web's rules,
 * and each field the web's card added after it (a share's files, the message an edit replaces, a change's rows and
 * who it reaches in the dock, the screenshots in the dock) never reached it. It reads the web's own rule now.
 */
export function approvalCard<Picture extends { id: string }>(
  action: ApprovalActionWords & { pictures?: readonly Picture[] },
): ApprovalCard<Picture> {
  const caption = approvalCaption(action);
  return {
    ...(caption ? { caption } : {}),
    pictures: action.pictures ?? [],
    body: approvalBodyOf(action),
  };
}
