import {
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type {
  OrganizationPlan,
  OrganizationPlanInvoice,
  OrganizationSeatPrice,
} from "@/lib/api/generated/model";
import {
  getOrganizationPlan,
  getOrganizationPlanPrice,
  listOrganizationPlanInvoices,
} from "@/lib/api/generated/organizations/organizations";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { type PaymentStanding, paymentStanding } from "@/lib/licence/billing";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { showCardNeeded } from "./card-needed";

/**
 * The organization's plan, as the server reads it: whether this OpenBot needs one at all, and where
 * the organization stands. `addCardUrl` is the server's verdict on who may add a card: present for
 * an owner or an admin, null for a member.
 */
export type PlanStatus = OrganizationPlan;

/** One invoice of the organization's plan. `url` opens it, on the payment company's own page. */
export type PlanInvoice = OrganizationPlanInvoice;

/** What the organization's seats cost now, and what one more adds. */
export type SeatPrice = OrganizationSeatPrice;

/** One page of the plan's invoices, and where the next one starts. */
export type PlanInvoicePage = {
  invoices: PlanInvoice[];
  nextCursor: string | null;
};

/** What an OpenBot that answers no plan address means: it needs none, as every self-hosted one. */
const NOT_REQUIRED: PlanStatus = {
  required: false,
  status: "not_required",
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
};

export const planKeys = {
  all: ["plan"] as const,
  current: () => ["plan", "current"] as const,
  invoicePages: () => ["plan", "invoices"] as const,
  price: () => ["plan", "price"] as const,
};

/**
 * The plan of the organization the person is working in.
 *
 * An OpenBot from before plans has no such address and answers not found: it needs no plan, so that
 * is read as not required. Any other failure is an error the screens draw nothing for.
 */
export function planQueryOptions() {
  return queryOptions({
    queryKey: planKeys.current(),
    queryFn: async ({ signal }): Promise<PlanStatus> => {
      try {
        return await getOrganizationPlan(organizationId(), {
          signal,
          fallback: "Couldn't load this organization's plan.",
        });
      } catch (error) {
        if (
          error instanceof ClientError &&
          error.status === 404 &&
          (error.code === undefined || error.code === "NOT_FOUND")
        )
          return NOT_REQUIRED;
        throw error;
      }
    },
  });
}

/**
 * The plan's invoices, a page at a time, the latest first. Only the organization's owner and admins
 * can read them.
 */
export function planInvoicePagesQueryOptions() {
  return infiniteQueryOptions({
    queryKey: planKeys.invoicePages(),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<PlanInvoicePage> => {
      const page = await listOrganizationPlanInvoices(
        organizationId(),
        pageParam ? { cursor: pageParam as string } : {},
        {
          signal,
          fallback: "Couldn't load your invoices. Try again in a moment.",
        },
      );
      return { invoices: page.invoices, nextCursor: page.nextCursor };
    },
    getNextPageParam: (page: PlanInvoicePage) => page.nextCursor ?? undefined,
  });
}

/**
 * What the organization's seats cost. Only its owner and admins can read it. The price of a seat
 * depends on how many there are, so the app works nothing out: it shows what this answers, and asks
 * again each time a screen that shows it opens.
 */
export function planPriceQueryOptions() {
  return queryOptions({
    queryKey: planKeys.price(),
    queryFn: async ({ signal }): Promise<SeatPrice | null> =>
      (
        await getOrganizationPlanPrice(organizationId(), {
          signal,
          fallback: "Couldn't load what this organization's plan costs.",
        })
      ).price,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

/**
 * The price for a screen to show: `undefined` while it is read, and null when it couldn't be, or when
 * the reader is no owner or admin of an organization that pays with a saved card (`billingUrl`).
 *
 * `now` is for a screen where a press costs more: what was read before is not shown while it is read
 * again, since somebody may have joined since.
 */
export function useSeatPrice(
  plan: PlanStatus | undefined,
  { now = false, wanted = true }: { now?: boolean; wanted?: boolean } = {},
): SeatPrice | null | undefined {
  const enabled = wanted && plan?.required === true && Boolean(plan.billingUrl);
  const read = useQuery({ ...planPriceQueryOptions(), enabled });
  if (!enabled) return null;
  if (read.isPending || (now && read.isFetching)) return undefined;
  return read.isError ? null : read.data;
}

/**
 * Whether the plan is paid for with a card saved in OpenBot: the server sends `cardOnFile`, with a card saved
 * or without. An organization that buys its seats first, and an OpenBot that needs no plan, are sent none, and
 * there nothing about a saved card, its invoices or canceling is shown.
 */
export const paysByCard = (plan: PlanStatus | undefined): boolean =>
  plan?.cardOnFile !== undefined;

/**
 * What an owner or an admin can do about ending the plan: `cancel` while it runs, `keep` once it is
 * canceled and until it ends, or null. Only where the server sends them the payment page
 * (`billingUrl`): an organization that pays another way is offered neither.
 */
export function planEnding(
  plan: PlanStatus | undefined,
): "cancel" | "keep" | null {
  if (!plan?.required || !plan.billingUrl) return null;
  if (plan.endsAt) return "keep";
  return plan.status === "active" || plan.status === "past_due"
    ? "cancel"
    : null;
}

/**
 * Whether the person's Bots can't run until a card is added: the free trial is used up (`none`). Never
 * while runs are left on the free trial (`free`), and never for a CopilotKit employee, whose own runs are
 * never refused for want of a plan, whatever the organization's status says.
 *
 * A failed payment (`past_due`) stops nobody by itself: for the days there are to pay everything runs, with
 * the warning over every page, and after them the billing state says `locked` and OpenBot is read-only
 * (`stopIfNeedsCard` asks for that itself). Only where an older server says nothing of that state
 * (`unsaid`) does `past_due` stop Bots, as it did when that server was built.
 */
export function needsCard(
  plan: PlanStatus | undefined,
  payment: PaymentStanding,
): boolean {
  return (
    organizationNeedsCard(plan) &&
    plan?.copilotKitEmployee !== true &&
    payment !== "locked" &&
    (plan?.status !== "past_due" || payment === "unsaid")
  );
}

/**
 * Whether the organization's card needs adding or updating, for the Plan row in Settings: the
 * organization's own bill, which a CopilotKit employee's colleagues depend on even though the
 * employee's own runs go on (`needsCard` is false for them).
 */
export function organizationNeedsCard(plan: PlanStatus | undefined): boolean {
  return (
    plan?.required === true &&
    (plan.status === "none" || plan.status === "past_due")
  );
}

/**
 * Whether the person has used up their free trial: the server sends the allowance's size only from
 * then on (`freeRunsAllowance`), so the number never shows before. A CopilotKit employee's too,
 * though their runs go on (`employeeTrialUsedUp`).
 */
export function trialUsedUp(plan: PlanStatus | undefined): boolean {
  return (
    (plan?.required === true &&
      plan.status === "none" &&
      typeof plan.freeRunsAllowance === "number") ||
    employeeTrialUsedUp(plan)
  );
}

/** From how much of the free trial used the message box and the Plan row say it is running out. */
export const RUNNING_LOW_PERCENT = 80;

/**
 * Whether most of the free trial is used but runs are still left: the message box warns, and the
 * Plan row offers the card where the server sent the way to add one. Never for a CopilotKit
 * employee, whose runs never stop, nor once a card is saved (`cardOnFile`), when nobody's do.
 */
export function trialRunningLow(plan: PlanStatus | undefined): boolean {
  return (
    plan?.required === true &&
    plan.status === "free" &&
    plan.copilotKitEmployee !== true &&
    plan.cardOnFile !== true &&
    typeof plan.freeRunsUsedPercent === "number" &&
    plan.freeRunsUsedPercent >= RUNNING_LOW_PERCENT
  );
}

/**
 * Whether a CopilotKit employee who is an owner or an admin can pay for the organization's other
 * members: their own plan reads `free`, but the server sends the payment page (`addCardUrl`) when
 * members who aren't employees need a card to keep running. Only the Plan row in Settings offers
 * it; nothing stops the employee's own AI actions.
 */
export function employeePaysForOthers(plan: PlanStatus | undefined): boolean {
  return (
    plan?.required === true &&
    plan.copilotKitEmployee === true &&
    plan.status === "free" &&
    typeof plan.addCardUrl === "string" &&
    plan.addCardUrl.length > 0
  );
}

/**
 * Whether the person is a CopilotKit employee who has used up the free trial in an organization
 * with no plan. Their own runs are never refused for want of a plan, so where everyone else reads
 * `none` they read `free` (no card, never blocked): the dialog says the trial is used up once, with
 * a thank-you in place of the way to pay. An organization on the plan or behind on a payment keeps
 * its own status, and this is false there.
 */
export function employeeTrialUsedUp(plan: PlanStatus | undefined): boolean {
  return (
    plan?.required === true &&
    plan.copilotKitEmployee === true &&
    plan.status === "free" &&
    typeof plan.freeRunsAllowance === "number"
  );
}

/**
 * Asked in front of every action that starts a run (sending a message, Run now, Work on it, a voice
 * call): when OpenBot is read-only for want of a payment, or the organization's plan, as last read, says
 * Bots can't run, the dialog that says why opens and the action is not sent. True when it stopped the
 * action.
 *
 * Read from the cache, so it costs nothing in front of every press. The dialog reads the plan again
 * each time it opens, so an admin who has just added a card on another page is let through on their
 * next try. A plan not read yet stops nothing; the server decides, and its refusal opens the same
 * dialog.
 */
export function stopIfNeedsCard(): boolean {
  const plan = queryClient.getQueryData<PlanStatus>(planKeys.current());
  const payment = paymentStanding(queryClient);
  if (payment !== "locked" && !needsCard(plan, payment)) return false;
  showCardNeeded();
  return true;
}

/**
 * The plan, once the app knows which organization it is working in: every page draws it, some
 * before the list of the person's organizations has answered, and the address names the one.
 * `fresh` reads it again on mount, for a screen that has just been told Bots can't run. `client`
 * names the query client, for a component drawn inside a conversation, whose components read no
 * query context of their own (`StarPrompt` names it the same way).
 */
export function usePlan({
  fresh = false,
  client,
}: {
  fresh?: boolean;
  client?: QueryClient;
} = {}): PlanStatus | undefined {
  const known = useCurrentOrganizationId() !== undefined;
  return useQuery(
    {
      ...planQueryOptions(),
      enabled: known,
      ...(fresh ? { refetchOnMount: "always" as const } : {}),
    },
    client,
  ).data;
}
