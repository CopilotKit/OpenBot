import { formatDate } from "@openbot/shared/time-text";
import { LICENSE_CONTACT } from "@/lib/licence/words";
import type { HeadsUp } from "./heads-up";
import {
  type PlanStatus,
  paysByCard,
  type SeatPrice,
  trialUsedUp,
} from "./queries";

/** OpenBot's pricing page, opened in a new tab from the heads-ups and from Settings. */
export const PRICING_URL = "https://open.bot/pricing";

/** The link to it, wherever it shows. */
export const SEE_PRICING = "See pricing";

/**
 * Under the Pricing row in Settings, which opens it. A plan paid for with a saved card has no free runs left
 * to speak of once it runs.
 */
export function pricingRow(plan: PlanStatus): string {
  return plan.status === "free" || !paysByCard(plan)
    ? "See what OpenBot costs once your free Bot runs are used."
    : "See what OpenBot costs.";
}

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
  /** With a card saved nobody is asked for anything at the limit: the paid plan starts by itself. */
  cardOnFile = false,
): { title: string; said: string } {
  const limit = headsUp.limit.toLocaleString();
  const onCard = admin
    ? `Your Bots keep running. At ${limit}, your paid plan starts on the card you saved.`
    : "Your Bots keep running, and there's nothing for you to do.";
  if (!headsUp.last)
    return {
      title: `You've used ${headsUp.used.toLocaleString()} of your ${limit} free Bot runs`,
      said: cardOnFile
        ? onCard
        : admin
          ? `Your Bots keep running as usual. When you reach ${limit}, you'll be asked to set up billing.`
          : `Your Bots keep running as usual. When you reach ${limit}, an admin will need to set up billing to keep them running.`,
    };
  const left = headsUp.limit - headsUp.used;
  return {
    title:
      left === 1
        ? "1 free Bot run left"
        : `${left.toLocaleString()} free Bot runs left`,
    said: cardOnFile
      ? onCard
      : admin
        ? `Just so you know, at ${limit} you'll be asked to set up billing. Until then, nothing changes and your Bots keep running.`
        : `Just so you know, at ${limit} an admin will need to set up billing to keep your Bots running. Until then, nothing changes.`,
  };
}

/** The date in the person's own words: "20 Dec 2026". */
export function onDate(at: string): string {
  return formatDate(at, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** What each member costs for a month where every one costs the same ({@link flatPrice}). */
const PRICE_AMOUNT = "$5";

/**
 * Whether every member costs the same, with no tax added: an organization that buys each seat first.
 * Where a card can be saved before one is needed (`cardOnFile` is sent) the price of a seat depends
 * on how many there are, and only the server's answer says it ({@link SeatPrice}).
 */
function flatPrice(plan: PlanStatus | undefined): boolean {
  return plan !== undefined && !paysByCard(plan);
}

/** "$30", or "$30.50" where there are cents. */
const seatDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  trailingZeroDisplay: "stripIfInteger",
} as Intl.NumberFormatOptions);

/** Cents as money, without them where there are none: "$30". */
function money(cents: number): string {
  return seatDollars.format(cents / 100);
}

/** "Your 3 seats cost $30 a month, before tax." */
function seatsCost({ seats, monthlyCents }: SeatPrice): string {
  return `${seats === 1 ? "Your 1 seat costs" : `Your ${seats.toLocaleString()} seats cost`} ${money(monthlyCents)} a month, before tax.`;
}

/**
 * The dialog's plan card, on the right of its title: the amount, and what it is for. Null where it
 * isn't known, or not yet.
 */
export function planCardPrice(
  plan: PlanStatus | undefined,
  price: SeatPrice | null | undefined,
): { amount: string; per: string } | null {
  if (flatPrice(plan))
    return { amount: PRICE_AMOUNT, per: "per member a month" };
  return price
    ? { amount: money(price.monthlyCents), per: "a month, before tax" }
    : null;
}

/** The dialog's plan card, for an admin: its name, and only what adding the card does. */
export const PLAN_CARD = {
  title: "Keep your Bots running",
  runsAgain: "Your Bots run again as soon as the card is added",
} as const;

/** The plan card's second line: "Covers everyone in Acme", and how many seats that is where it's known. */
export function coversEveryone(
  organizationName: string | undefined,
  price?: SeatPrice | null,
): string {
  const seats = price
    ? `: ${price.seats.toLocaleString()} ${price.seats === 1 ? "seat" : "seats"}`
    : "";
  return `Covers everyone in ${organizationName?.trim() || "this organization"}${seats}`;
}

/**
 * The plan card's last line, only where a saved card adds seats by itself (`cardOnFile` is sent):
 * what the next one adds, or, where that couldn't be read, where the price is.
 */
export function cardAddsSeats(
  plan: PlanStatus | undefined,
  price: SeatPrice | null | undefined,
): string | null {
  if (plan?.cardOnFile === undefined) return null;
  if (price === null) return "The payment page says what it costs";
  if (price?.nextSeatCents === 0)
    return "Inviting somebody adds nothing to your bill for now";
  return price && price.nextSeatCents > 0
    ? `Inviting somebody adds a seat: ${money(price.nextSeatCents)} more a month`
    : "Inviting somebody adds a seat to your next invoice";
}

/**
 * Under the admins a member is told to ask, while the free trial is what stopped them. What the
 * whole organization pays is for its owner and admins.
 */
function priceForEach(plan: PlanStatus | undefined): string | null {
  return flatPrice(plan) ? `It's ${PRICE_AMOUNT} per member a month.` : null;
}

/**
 * Said to an owner or an admin whose saved card was declined (`cardDeclined`, sent to nobody else),
 * wherever a card is asked for, so they use another one.
 */
const CARD_DECLINED = "Your last card was declined";

/** Said wherever Bots stop for want of a card, so nobody thinks their work is gone. */
export const NOTHING_LOST = "Your Bots, conversations and memory are all kept.";

/** Under the Plan row's bar while runs are left: what happens at 100%. */
export function whenUsedUp(plan: PlanStatus): string {
  return plan.cardOnFile
    ? "When it's used up, your Bots keep running."
    : "When it's used up, Bots pause until a card is added.";
}

/**
 * The Card row, for an owner or an admin: what a saved card does by itself, and what it pays. The
 * free Bot runs are each person's own, so the plan starts with the first person to use theirs up.
 * That inviting somebody adds a seat is said where they invite, and on the payment page before the
 * card is saved.
 */
export function cardRowWords(
  plan: PlanStatus,
  /** What the seats cost. Without it the row names no amount. */
  price: SeatPrice | null | undefined,
): {
  said: string;
  action: string;
} {
  const cost = price ? ` ${seatsCost(price)}` : "";
  if (plan.endsAt)
    return {
      said: `${plan.cardOnFile ? "A card is saved" : "No card is saved"}. Your plan ends on ${onDate(plan.endsAt)} and won't renew.`,
      action: plan.cardOnFile ? "Change card" : "Add a card",
    };
  if (plan.status === "active" || plan.status === "past_due")
    return plan.cardOnFile
      ? {
          said: `A card is saved, and pays for your plan.${cost}`,
          action: "Change card",
        }
      : {
          said: `No card is saved for your next payment.${cost}`,
          action: "Add a card",
        };
  if (plan.cardDeclined)
    return {
      said: `${CARD_DECLINED}. Add another one and nobody's Bots stop.${cost}`,
      action: "Add a card",
    };
  const free = `You pay nothing until somebody here uses up their own free Bot runs. Then your paid plan starts.${cost}`;
  return plan.cardOnFile
    ? {
        said: `A card is saved, so nobody's Bots stop. ${free}`,
        action: "Change card",
      }
    : {
        said: `Add a card now and nobody's Bots stop. ${free}`,
        action: "Add a card",
      };
}

/** The Billing address row, while the address is missing. Nothing stops for it. */
export const ADDRESS_NEEDED = {
  said: "We need your billing address to work out sales tax. Nothing stops in the meantime.",
  action: "Add address",
} as const;

/**
 * What to say to a person sent back because no payment page opened, from the address they came back
 * to, and whether trying again can help (`tryAgain`). It can't where the organization is too big to
 * buy the plan by itself, where the page was refused for good, or where the person may not manage the
 * plan. Null for anybody else.
 */
export function noPaymentPage(
  search: string,
): { said: string; contactSales: boolean; tryAgain: boolean } | null {
  switch (new URLSearchParams(search).get("planCheckout")) {
    case "contact-sales":
      return {
        said: "Your organization is too big to buy this plan online.",
        contactSales: true,
        tryAgain: false,
      };
    case "refused":
      return {
        said: `Couldn't open the payment page. Email ${LICENSE_CONTACT} to sort it out.`,
        contactSales: false,
        tryAgain: false,
      };
    case "admins-only":
      return {
        said: "Only an owner or an admin of this organization can manage its plan.",
        contactSales: false,
        tryAgain: false,
      };
    case "unavailable":
      return {
        said: "Couldn't open the payment page. Try again in a moment.",
        contactSales: false,
        tryAgain: true,
      };
    default:
      return null;
  }
}

/** The link beside it that writes to sales. */
export const CONTACT_SALES = {
  label: "Contact Sales",
  href: `mailto:${LICENSE_CONTACT}`,
} as const;

/**
 * What inviting somebody costs, in the Invite dialog: what this seat adds, and the new total. Null
 * where the server says nothing about a saved card (`cardOnFile`): no plan is needed there, or each
 * seat is bought first and the server's own refusal says the price.
 */
export function seatCost(
  plan: PlanStatus | undefined,
  price: SeatPrice | null | undefined,
): string | null {
  if (!plan?.required || plan.cardOnFile === undefined) return null;
  if (price === undefined) return "Checking what this seat costs…";
  const running = plan.status === "active" || plan.status === "past_due";
  if (!price)
    return running
      ? "This adds a seat to your plan. We couldn't check what it costs just now."
      : "This adds a seat. You pay nothing until your paid plan starts.";
  // Past the largest number of seats with a price, nothing is added until one is agreed.
  if (price.nextSeatCents === 0)
    return "This adds a seat, and nothing to your bill for now.";
  const more = `${money(price.nextSeatCents)} a month, before tax`;
  if (plan.endsAt)
    return `This adds a seat until your plan ends on ${onDate(plan.endsAt)}. It goes on your last invoice, at ${more}.`;
  const total = money(price.monthlyCents + price.nextSeatCents);
  return running
    ? `This adds a seat: ${more}. Your plan goes from ${money(price.monthlyCents)} to ${total} a month. The rest of this month goes on your next invoice.`
    : `This adds a seat: ${more}, once your paid plan starts. Your plan will then be ${total} a month.`;
}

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
export function othersNeedACard(
  plan: PlanStatus,
  price: SeatPrice | null | undefined,
): string {
  const cost = flatPrice(plan)
    ? ` It's ${PRICE_AMOUNT} a month for each member.`
    : price
      ? ` ${seatsCost(price)}`
      : "";
  return `Everyone else in this organization needs a card added to keep their Bots running.${cost}`;
}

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
   * same thing. The price is the dialog's to say: here it would take the bar onto a
   * second line over every page.
   */
  if (plan.cardDeclined)
    return `${CARD_DECLINED}. Add another card to keep your Bots running.`;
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
      : plan.cardDeclined
        ? "until another card is added"
        : "until a card is added";
  const who = includingYou
    ? count === 1
      ? "You and 1 other person"
      : `You and ${count.toLocaleString()} others`
    : count === 1
      ? "1 person"
      : `${count.toLocaleString()} people`;
  const said = `${who} can't run Bots ${until}.`;
  if (plan.status === "past_due")
    return `Your last payment didn't go through. ${said}`;
  return plan.cardDeclined ? `${CARD_DECLINED}. ${said}` : said;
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
      if (plan.endsAt) return `Active until ${onDate(plan.endsAt)}`;
      return plan.renewsAt
        ? `Active, renews ${onDate(plan.renewsAt)}`
        : "Active";
    case "past_due":
      return "Last payment failed";
    case "none":
      if (plan.cardDeclined) return CARD_DECLINED;
      return trialUsedUp(plan) ? "Free trial used up" : "No plan yet";
    default:
      return "Couldn't check the plan just now";
  }
}

/** Under the Cancel plan row, which opens the screen that says what canceling does. */
export const CANCEL_ROW = "Stop your plan from renewing.";

/** Under the Invoices row, which opens them. */
export const INVOICES_ROW = "See what you've been billed.";

/**
 * What canceling does, said before it is done: when Bots stop, what is kept, and the money. The
 * date is the end of the month already paid for (`renewsAt`), which a plan whose last payment failed
 * doesn't have: `stopsOn` is the day Bots stop for that, where the billing state has said it. It is said
 * here and not left to the warning at the top, which can be closed.
 */
export function cancelWords(
  plan: PlanStatus,
  stopsOn: string | null = null,
): string[] {
  const paidUntil = plan.endsAt ?? plan.renewsAt;
  const end = paidUntil ? onDate(paidUntil) : null;
  return [
    end
      ? `Your plan runs until ${end}, and everyone's Bots keep running until then.`
      : "Your plan runs until the end of this billing month.",
    // Canceling pays nothing, so the 14 days after a failed payment go on as they were, and end read-only.
    plan.status === "past_due"
      ? `Your last payment failed, and canceling gives no extra time. Unless the card is updated, Bots stop ${stopsOn ? `on ${stopsOn}` : "14 days after it failed"} and OpenBot becomes read-only.`
      : "After that, people with free Bot runs left can still use them. Everyone else's Bots pause.",
    `Nothing is deleted. ${NOTHING_LOST}`,
    "This month isn't refunded. If you added people this month, their seats go on one last invoice.",
    "You can keep your plan any time before it ends.",
  ];
}

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

/** An invoice's total with its tax: "$10.88". */
export function invoiceTotal(cents: number): string {
  return dollars.format(cents / 100);
}

/**
 * Where an invoice stands, a refund in the words of the payment company's own receipt and lists. A
 * status this app doesn't know shows none, so its invoice still has its row.
 */
export function invoiceStatus(
  status: string,
  /** What was given back, as money: "$2.50". */
  refunded?: string,
): string | null {
  switch (status) {
    case "paid":
      return "Paid";
    case "unpaid":
      return "Not paid yet";
    case "refunded":
      return "Refunded";
    case "partially_refunded":
      return refunded ? `Partial refund of ${refunded}` : "Partial refund";
    default:
      return null;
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
  if (plan?.cardDeclined)
    return {
      title: CARD_DECLINED,
      said: `Your Bots are paused until another card is added. ${NOTHING_LOST}`,
      meter: false,
      plan: true,
      ask: null,
    };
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
          note: priceForEach(plan),
        },
  };
}

/**
 * "All 50 Bot runs in your free trial are used, so your 6 Bots are paused.": the size where it was sent, and
 * the Bots where they are known. Where a saved card pays, one person's runs start everybody's plan, so it says
 * whose they are: "You've used all 50 of your own free Bot runs".
 */
function allUsedPaused(plan: PlanStatus | undefined, bots?: number): string {
  const allowance = plan?.freeRunsAllowance;
  const size =
    typeof allowance === "number" ? allowance.toLocaleString() : null;
  const used = paysByCard(plan)
    ? `You've used all ${size ? `${size} ` : ""}of your own free Bot runs`
    : size
      ? `All ${size} Bot runs in your free trial are used`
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
 * price everyone else pays where that is one price, and a thank-you in place of the way to pay. Kept
 * as they were asked for.
 */
export function employeeStoppedWords(plan: PlanStatus | undefined): {
  title: string;
  said: string;
  next: string;
} {
  return {
    title: "You've used your free trial",
    said: flatPrice(plan)
      ? `${allUsed(plan)} From now on, OpenBot is ${PRICE_AMOUNT} a month for each member of this organization.`
      : allUsed(plan),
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
