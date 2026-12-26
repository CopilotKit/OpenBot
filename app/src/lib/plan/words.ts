import { formatDate } from "@openbot/shared/time-text";
import type { HeadsUp } from "./heads-up";
import { type PlanStatus, trialUsedUp } from "./queries";

/** OpenBot's pricing page, opened in a new tab from the heads-ups and from Settings. */
export const PRICING_URL = "https://open.bot/pricing";

/** The link to it, wherever it shows. */
export const SEE_PRICING = "See pricing";

/** Under the Pricing row in Settings, which opens it. */
export const PRICING_ROW =
  "See what OpenBot costs once your free Bot runs are used.";

/** "212 of 500 Bot runs used": the person's own count, as the server bills by it. */
export function runsUsed(used: number, limit: number): string {
  return `${used.toLocaleString()} of ${limit.toLocaleString()} Bot runs used`;
}

/**
 * What a heads-up before the limit says. No price: only that nothing stops now, and what happens at
 * the limit, for whoever sets up billing. The first says how many are used, the last how many are
 * left.
 */
export function headsUpWords(
  headsUp: HeadsUp,
  admin: boolean,
): { title: string; said: string } {
  const limit = headsUp.limit.toLocaleString();
  if (!headsUp.last)
    return {
      title: `You've used ${headsUp.used.toLocaleString()} of your ${limit} free Bot runs`,
      said: admin
        ? `Your Bots keep running as usual. When you reach ${limit}, you'll be asked to set up billing.`
        : `Your Bots keep running as usual. When you reach ${limit}, an admin will need to set up billing to keep them running.`,
    };
  const left = headsUp.limit - headsUp.used;
  return {
    title:
      left === 1
        ? "1 free Bot run left"
        : `${left.toLocaleString()} free Bot runs left`,
    said: admin
      ? `Just so you know, at ${limit} you'll be asked to set up billing. Until then, nothing changes and your Bots keep running.`
      : `Just so you know, at ${limit} an admin will need to set up billing to keep your Bots running. Until then, nothing changes.`,
  };
}

/** The date in the person's own words: "20 Dec 2026". */
function onDate(at: string): string {
  return formatDate(at, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** What OpenBot costs a member for a month, in dollars, once the free trial is used up. */
const PRICE_DOLLARS = 5;

/** What OpenBot costs a member for a month: "$5". */
export const PRICE_AMOUNT = `$${PRICE_DOLLARS}`;

/** What OpenBot costs once the free trial is used up, as every screen says it in a sentence. */
export const PRICE = `${PRICE_AMOUNT} a month for each member of this organization`;

/** After the price on the dialog's plan card: "$5 per member a month". */
export const PRICE_PER = "per member a month";

/** The dialog's plan card, for an admin: its name, and only what adding the card does. */
export const PLAN_CARD = {
  title: "Keep your Bots running",
  runsAgain: "Your Bots run again as soon as the card is added",
} as const;

/** The plan card's second line: "Covers everyone in Acme". */
export function coversEveryone(organizationName: string | undefined): string {
  return `Covers everyone in ${organizationName?.trim() || "this organization"}`;
}

/** Under the admins a member is told to ask, while the free trial is what stopped them. */
export const PRICE_FOR_EACH = `It's ${PRICE_AMOUNT} ${PRICE_PER}.`;

/** Said wherever Bots stop for want of a card, so nobody thinks their work is gone. */
export const NOTHING_LOST = "Your Bots, conversations and memory are all kept.";

/** Under the Plan row's bar while runs are left: what happens at 100%. */
export const WHEN_USED_UP =
  "When it's used up, Bots pause until a card is added.";

/**
 * Said to a CopilotKit employee once their free trial is used up, in place of the way to pay: their
 * runs are free. Kept word for word as it was asked for.
 */
export const COPILOTKIT_EMPLOYEE_LINE =
  "Free because you're a CopilotKit employee. Thanks, Uncle Atai!";

/**
 * On the Plan row, for a CopilotKit employee who is an admin of an organization whose other members
 * need a card: their own runs are free, everyone else's aren't.
 */
export const OTHERS_NEED_A_CARD = `Everyone else in this organization needs a card added to keep their Bots running. It's ${PRICE_AMOUNT} a month for each member.`;

/** Under the photo of Sentry that follows that line, word for word as it was asked for. */
export const SENTRY_LINE = "Sentry loves you too.";

/** What the photo shows, for a screen reader and for anyone whose browser doesn't draw it. */
export const SENTRY_ALT =
  "Sentry, a white golden retriever, sitting on a rock above a mountain meadow";

/** The button that takes an admin to add or update the card. */
export function cardAction(plan: PlanStatus): string {
  return plan.status === "past_due" ? "Update card" : "Add a card";
}

/**
 * The notice over every page while Bots can't run, in the words its reader can act on: an admin is
 * told what to do, a member who to ask.
 */
export function blockedNotice(plan: PlanStatus): string {
  const admin = plan.addCardUrl !== null;
  // An admin's bar has Update card beside it, which says what to do: the sentence says what happened.
  if (plan.status === "past_due")
    return admin
      ? "Your last payment didn't go through, so Bots can't run."
      : "Bots can't run until an admin updates this organization's card.";
  /*
   * As the server begins its refusal of a run, so the bar, the refused turn and the dialog say the
   * same thing. The price is the dialog's to say (`PRICE`): here it would take the bar onto a
   * second line over every page.
   */
  return admin
    ? "You've used your free trial. Add a card to keep your Bots running."
    : "You've used your free trial. Ask an admin to add a card to keep your Bots running.";
}

/**
 * The bar's sentence for a member once the server names who to ask (`admins`): the names follow it,
 * each a link to write to them.
 */
export function askNamedNotice(plan: PlanStatus): string {
  return plan.status === "past_due"
    ? "Bots can't run until this organization's card is updated. Ask an admin:"
    : "You've used your free trial. Ask an admin to add a card:";
}

/**
 * The bar's sentence for an owner or an admin while members wait on the card (`heldBackCount`):
 * "3 people can't run Bots until a card is added.", or "You and 2 others…" when the reader's own
 * runs wait too. A failed payment says so first.
 */
export function heldBackNotice(
  plan: PlanStatus,
  count: number,
  includingYou: boolean,
): string {
  const until =
    plan.status === "past_due"
      ? "until the card is updated"
      : "until a card is added";
  const who = includingYou
    ? count === 1
      ? "You and 1 other person"
      : `You and ${count.toLocaleString()} others`
    : count === 1
      ? "1 person"
      : `${count.toLocaleString()} people`;
  const said = `${who} can't run Bots ${until}.`;
  return plan.status === "past_due"
    ? `Your last payment didn't go through. ${said}`
    : said;
}

/** "Bo Park, Carl Diaz and 3 more": the names the bar has room for, then how many others. */
export function namesAndMore(names: readonly string[], total: number): string {
  const more = total - names.length;
  if (more > 0) return `${names.join(", ")} and ${more.toLocaleString()} more`;
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export { ASK_SECTION, HELD_BACK_SECTION } from "./people-words";

/** The subject of the email a member writes to an admin from a name. */
export function askSubject(plan: PlanStatus): string {
  return plan.status === "past_due"
    ? "Please update our OpenBot card"
    : "Please add a card to OpenBot";
}

/** "42%", whole and between 0 and 100. */
function percentOf(percent: number): string {
  return `${Math.min(100, Math.max(0, Math.round(percent)))}%`;
}

/** "42% used": how much of the free trial is gone, never the count or the cap. */
export function trialUsed(percent: number): string {
  return `${percentOf(percent)} used`;
}

/** What the Plan row on the organization's settings says about where it stands. */
export function planSummary(plan: PlanStatus): string {
  switch (plan.status) {
    case "free":
    case "trialing":
      return "Free trial";
    case "active":
      return plan.renewsAt
        ? `Active, renews ${onDate(plan.renewsAt)}`
        : "Active";
    case "past_due":
      return "Last payment failed";
    case "none":
      return trialUsedUp(plan) ? "Free trial used up" : "No plan yet";
    default:
      return "Couldn't check the plan just now";
  }
}

/** What the dialog that stops an AI action says, for the plan that stopped it. */
export type StoppedWords = {
  title: string;
  /** What happened, the Bots it paused, and that nothing is lost. One paragraph under the title. */
  said: string;
  /** Whether the free trial's bar shows, full: once it is used up, not for a failed payment. */
  meter: boolean;
  /** Whether an admin sees the plan card with the price: the free trial, not a failed payment. */
  plan: boolean;
  /**
   * For a member, who can't add the card: the label over the admins to ask, the sentence said alone
   * when no admin can be named, and a line under the admins. Null for an admin, whose button says
   * what to do.
   */
  ask: { label: string; alone: string; note: string | null } | null;
};

/**
 * The dialog's words. Once the free trial is used up it names the allowance the server sent
 * (`freeRunsAllowance`, never sent before then) and how many Bots that paused, and says the
 * person's work is kept. An admin's button says what to do; a member is told to ask an admin. A
 * failed payment says so instead, with no bar and no price.
 */
export function stoppedWords(
  plan: PlanStatus | undefined,
  /** Where the reader adds a card: only an owner or an admin is sent one. */
  addCardUrl: string | null | undefined = plan?.addCardUrl,
  /** How many of the person's Bots are paused, once their list is read. */
  bots?: number,
): StoppedWords {
  const admin = Boolean(addCardUrl);
  if (plan?.status === "past_due")
    return {
      title: "Your last payment didn't go through",
      said: `Bots can't run until this organization's card is updated. ${NOTHING_LOST}`,
      meter: false,
      plan: false,
      ask: admin
        ? null
        : {
            label: "Ask an admin to update the card",
            alone: "Ask an admin of this organization to update the card.",
            note: null,
          },
    };
  // The title as the bar and the server's refusal begin, so the three read as one.
  return {
    title: "You've used your free trial",
    said: `${allUsedPaused(plan, bots)} ${NOTHING_LOST}`,
    meter: true,
    plan: admin,
    ask: admin
      ? null
      : {
          label: "Ask an admin to add a card",
          alone: "Ask an admin of this organization to add a card.",
          note: PRICE_FOR_EACH,
        },
  };
}

/**
 * "All 50 Bot runs in your free trial are used, so your 6 Bots are paused.": the size where it was
 * sent, and the Bots where they are known.
 */
function allUsedPaused(plan: PlanStatus | undefined, bots?: number): string {
  const allowance = plan?.freeRunsAllowance;
  const used =
    typeof allowance === "number"
      ? `All ${allowance.toLocaleString()} Bot runs in your free trial are used`
      : "All the Bot runs in your free trial are used";
  if (!bots) return `${used}.`;
  return bots === 1
    ? `${used}, so your Bot is paused.`
    : `${used}, so your ${bots.toLocaleString()} Bots are paused.`;
}

/** "Your free trial was 500 Bot runs, and they're all used.", with the size where it was sent. */
function allUsed(plan: PlanStatus | undefined): string {
  const allowance = plan?.freeRunsAllowance;
  return typeof allowance === "number"
    ? `Your free trial was ${allowance.toLocaleString()} Bot runs, and they're all used.`
    : "All the Bot runs in your free trial are used.";
}

/**
 * The dialog's words for a CopilotKit employee whose free trial is used up: the same news, the
 * price everyone else pays, and a thank-you in place of the way to pay. Kept as they were asked for.
 */
export function employeeStoppedWords(plan: PlanStatus | undefined): {
  title: string;
  said: string;
  next: string;
} {
  return {
    title: "You've used your free trial",
    said: `${allUsed(plan)} From now on, OpenBot is ${PRICE}.`,
    next: COPILOTKIT_EMPLOYEE_LINE,
  };
}

/**
 * The quiet note under the message box once most of the free trial is used (`trialRunningLow`):
 * how much, then what to do. An admin with the way to add a card gets a link (`action`); a member
 * is told to ask; an admin the server sent no way yet is told what happens at 100%.
 */
export function runningLowWords(
  plan: PlanStatus,
  admin: boolean,
): { said: string; next: string | null; action: string | null } {
  const said = `${percentOf(plan.freeRunsUsedPercent ?? 0)} of your free trial used`;
  if (plan.addCardUrl) return { said, next: null, action: cardAction(plan) };
  return {
    said,
    next: admin
      ? "At 100%, Bots pause until a card is added"
      : "Ask an admin to add a card",
    action: null,
  };
}
