import { type PlanStatus, trialUsedUp } from "./queries";

/** The date in the person's own words: "20 Dec 2026". */
function onDate(at: string): string {
  return new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** What OpenBot costs a member for a month, once the free trial is used up. */
export const PRICE_AMOUNT = "$5";

/** What OpenBot costs once the free trial is used up, as every screen says it in a sentence. */
export const PRICE = `${PRICE_AMOUNT} a month for each member of this organization`;

/** After the price where the dialog shows it large: "$5 per member per month". */
export const PRICE_PER = "per member per month";

/** Under the price: what it pays for, and only what the plan does. */
export const PRICE_COVERS =
  "Keeps the Bots running for everyone in this organization.";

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
export const OTHERS_NEED_A_CARD =
  "Everyone else in this organization needs a card added to keep their Bots running. It's $5 a month for each member.";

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
  if (plan.status === "past_due")
    return admin
      ? "Your last payment didn't go through, so Bots can't run. Update your card to carry on."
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
  /** What happened, and that nothing is lost. One paragraph under the title. */
  said: string;
  /** Whether the price shows under it: once the free trial is used up, not for a failed payment. */
  price: boolean;
  /**
   * For a member, who can't add the card: who to ask (the dialog names the admins after it). Null
   * for an admin, whose button says what to do.
   */
  ask: string | null;
};

/**
 * The dialog's words. Once the free trial is used up it names the allowance the server sent
 * (`freeRunsAllowance`, never sent before then), says the person's work is kept, and shows the
 * price. An admin's button says what to do; a member is told to ask an admin. A failed payment says
 * so instead, with no price.
 */
export function stoppedWords(
  plan: PlanStatus | undefined,
  /** Where the reader adds a card: only an owner or an admin is sent one. */
  addCardUrl: string | null | undefined = plan?.addCardUrl,
): StoppedWords {
  const admin = Boolean(addCardUrl);
  if (plan?.status === "past_due")
    return {
      title: "Your last payment didn't go through",
      said: `Bots can't run until this organization's card is updated. ${NOTHING_LOST}`,
      price: false,
      ask: admin ? null : "Ask an admin to update the card.",
    };
  // The title as the bar and the server's refusal begin, so the three read as one.
  return {
    title: "You've used your free trial",
    said: `${allUsed(plan)} ${NOTHING_LOST}`,
    price: true,
    ask: admin ? null : "Ask an admin to add a card.",
  };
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
