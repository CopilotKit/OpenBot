import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import {
  CLOUD_SIGN_IN_TITLE,
  CloudSignIn,
} from "@/components/auth/cloud-sign-in";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Trademarked } from "@/components/edition/brand-name";
import { PlanBanner } from "@/components/layout/plan-banner";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { CancelPlanPage } from "@/components/plan/cancel-plan-page";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { PlanInvoicesPage } from "@/components/plan/invoices-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { billingKey } from "@/lib/licence/billing";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { type PlanStatus, planKeys } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";

/**
 * The places an organization's plan shows, as a page of their own for plan-notices-layout.test.tsx
 * to bundle and load in Chromium: the bar over every page, the Plan row on the organization's
 * settings, the chat when a run is refused for want of a plan, and the dialog once the free trial
 * is used up. Every answer the screens read is put in the cache first, as the server would answer
 * it, and nothing is fetched.
 *
 * `?scene=shell|settings|chat|dialog|signin|cancel|invoices`, `?plan=<status>`, `?admin=1` for an owner, `?theme=dark`,
 * `?employee=1` for a CopilotKit employee past the free allowance (with `plan=free`), and `?pays=1`
 * for one who is an admin of an organization whose other members need a card.
 */
const query = new URLSearchParams(location.search);
const scene = query.get("scene") ?? "shell";
const status = query.get("plan") ?? "trialing";
const admin = query.get("admin") === "1";
/** A CopilotKit employee past the free allowance: still `free`, the allowance sent, never a card. */
const employee = query.get("employee") === "1";
/** With `employee=1`: an admin whose organization needs a card for the members who aren't employees. */
const paysForOthers = query.get("pays") === "1";
/**
 * `?people=1`: the people the plan names, as the server sends them: to a member whose Bots can't
 * run, the owner and an admin to ask; to an owner, five members who wait on the card, three named.
 */
const people = query.get("people") === "1";
/**
 * `?billing=`: an organization that can save a card before one is needed. `none` has no card,
 * `saved` has one, `address` has one and no billing address, and `ending` has one and a canceled
 * plan that still runs. `declined` had one, and the bank refused it.
 */
const billing = query.get("billing") ?? "";
if (query.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const ORG = "Jq3xT9mLw2Vb8RnC5sYd0fKe";
const ADD_CARD = `/api/auth/hosted/checkout?organizationId=${ORG}`;
const DAY = 24 * 60 * 60 * 1000;

const plan: PlanStatus = {
  required: status !== "not_required",
  status,
  // As the server sends it: the share used while runs are left, and the allowance once they're gone.
  ...(status === "free" ? { freeRunsUsedPercent: 42 } : {}),
  ...(status === "none" || employee
    ? { freeRunsUsedPercent: 100, freeRunsAllowance: 500 }
    : {}),
  ...(employee ? { copilotKitEmployee: true } : {}),
  trialEndsAt: null,
  renewsAt:
    status === "active" && billing !== "ending"
      ? new Date(Date.now() + 12 * DAY).toISOString()
      : null,
  ...(billing === "ending"
    ? { endsAt: new Date(Date.now() + 12 * DAY).toISOString() }
    : {}),
  // Only while a card is needed, and only for an admin: never on the free allowance.
  addCardUrl:
    admin &&
    (status === "none" || status === "past_due" || paysForOthers || people)
      ? ADD_CARD
      : null,
  ...(billing
    ? {
        cardOnFile: billing !== "none" && billing !== "declined",
        ...(admin && billing === "declined" ? { cardDeclined: true } : {}),
        billingUrl: admin
          ? `/api/auth/hosted/billing?organizationId=${ORG}`
          : null,
        ...(admin && billing === "address"
          ? { billingAddressNeeded: true }
          : {}),
      }
    : {}),
  ...(people && !admin && (status === "none" || status === "past_due")
    ? {
        admins: [
          {
            id: "ines",
            email: "ines.duarte@acme-research.com",
            name: "Ines Duarte",
            image: null,
            role: "owner" as const,
          },
          {
            id: "priya",
            email: "priya@acme-research.com",
            name: "Priya Raman",
            image: null,
            role: "admin" as const,
          },
        ],
      }
    : {}),
  ...(people && admin
    ? {
        heldBack: [
          ["sam", "Sam Okafor"],
          ["bo", "Bo Park"],
          ["lena", null],
        ].map(([id, name]) => ({
          id: id as string,
          email: `${id}@acme-research.com`,
          name,
          image: null,
          role: "member" as const,
        })),
        heldBackCount: 5,
      }
    : {}),
};

/** What the server says the seats cost: long amounts, so a narrow window has the most to fit. */
const price = { seats: 1240, monthlyCents: 1_234_550, nextSeatCents: 1250 };

// Nothing else is fetched: every other answer is in the cache, and stays the answer. The plan is
// served too, since a refused run reads it again, and the price, which is never kept.
globalThis.fetch = (async (input: RequestInfo | URL) =>
  String(input).endsWith("/plan")
    ? Response.json(plan)
    : String(input).endsWith("/plan/price")
      ? Response.json({ price })
      : new Response(null, { status: 404 })) as unknown as typeof fetch;
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
setCurrentOrganization(ORG);
queryClient.setQueryData(planKeys.current(), plan);
// An older server, which has no billing state of an organization to give: the plan alone says what stops.
queryClient.setQueryData(billingKey, null);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  hostedSignIn: true,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "ana",
  email: "ana@example.com",
  name: "Ana Lopez",
  role: admin ? "owner" : "member",
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    {
      id: ORG,
      slug: "acme-research",
      name: "Acme Research",
      role: admin ? "owner" : "member",
      active: true,
      personal: false,
    },
  ],
  canCreate: true,
  currentId: ORG,
});
// The Members and Invitations lists read a page at a time: one page each, the last.
const onePage = <T,>(key: string, items: T[]) => ({
  pages: [{ [key]: items, nextCursor: null }],
  pageParams: [""],
});
const MEMBERS = [
  {
    id: "ana",
    email: "ana@example.com",
    name: "Ana Lopez",
    image: null,
    role: "owner",
    joinedAt: "2026-11-20T09:00:00Z",
    removable: false,
    assignableRoles: [],
  },
  {
    id: "sam",
    email: "sam@example.com",
    name: "Sam Okafor",
    image: null,
    role: "member",
    joinedAt: "2026-11-20T10:00:00Z",
    removable: admin,
    assignableRoles: admin ? ["admin"] : [],
  },
];
queryClient.setQueryData(
  organizationKeys.memberPages(ORG),
  onePage("members", MEMBERS),
);
queryClient.setQueryData(
  organizationKeys.sentInvitationPages(ORG),
  onePage("invitations", []),
);

// The plan's invoices: one still to be paid, two refunded, and an organization large enough for a
// long total.
queryClient.setQueryData(planKeys.invoicePages(), {
  pages: [
    {
      invoices: [
        ["in_3", "2026-12-28T12:00:00Z", 1_234_567, "unpaid"],
        ["in_2", "2026-11-28T12:00:00Z", 1_234_567, "partially_refunded"],
        ["in_1", "2026-10-28T12:00:00Z", 1088, "refunded"],
        ["in_0", "2026-09-28T12:00:00Z", 544, "paid"],
      ].map(([id, issuedAt, totalCents, status]) => ({
        id,
        issuedAt,
        totalCents,
        status,
        ...(status === "partially_refunded" ? { refundedCents: 123_456 } : {}),
        ...(status === "refunded" ? { refundedCents: totalCents } : {}),
        url: `https://invoice.example/${id}`,
      })),
      nextCursor: "in_0",
    },
  ],
  pageParams: [""],
});

// As the server words the refusal of a run (the problem's detail), for an admin and for a member.
const REFUSED =
  status === "past_due"
    ? "This organization's last payment didn't go through, so Bots can't run until the card is updated."
    : plan.cardDeclined
      ? "Your last card was declined. Add another card to keep your Bots running."
      : plan.addCardUrl !== null
        ? billing
          ? "You've used your free trial. Add a card to keep your Bots running."
          : "You've used your free trial. Add a card to keep your Bots running for $5 a month for each member."
        : "You've used your free trial. Ask an admin to add a card to keep your Bots running.";
const ASKED: Message[] = [
  { id: "u1", role: "user", content: "Summarize this week's signups for me" },
];

function Scene() {
  if (scene === "settings") return <OrganizationSettingsPage />;
  if (scene === "cancel") return <CancelPlanPage />;
  if (scene === "invoices") return <PlanInvoicesPage />;
  // OpenBot Cloud's sign-in, in the column and under the heading routes/sign.tsx draws it in.
  if (scene === "signin")
    return (
      <div className="flex w-full justify-center">
        <div className="flex w-full max-w-82 flex-col items-center p-4">
          <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
            <Trademarked>{CLOUD_SIGN_IN_TITLE}</Trademarked>
          </h1>
          <div className="mt-8 w-full">
            <CloudSignIn />
          </div>
        </div>
      </div>
    );
  // The dialog over the page it opens on, as the signed-in layout mounts it.
  if (scene === "dialog")
    return (
      <>
        <OrganizationSettingsPage />
        <CardNeededDialog />
      </>
    );
  if (scene === "chat")
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ChatTranscript
          messages={ASKED}
          restoring={false}
          stopped={{ message: REFUSED }}
        />
      </div>
    );
  return (
    <h1 className="p-4 font-semibold text-2xl" data-below="">
      Start a conversation
    </h1>
  );
}

const width = Number(query.get("width") ?? 650);
const rootRoute = createRootRoute({
  component: () => (
    <div
      className="flex h-svh flex-col overflow-auto bg-background text-foreground"
      style={{ width }}
    >
      <PlanBanner />
      <Scene />
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
