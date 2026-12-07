import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { BeingDeletedGate } from "@/components/auth/being-deleted-page";
import { GroupChat } from "@/components/channels/group-chat";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { ThemeProvider } from "@/components/theme-provider";
import { DeletionReceiptPage } from "@/components/settings/deletion-receipt";
import {
  showBeingDeleted,
  signOutAfterReceipt,
} from "@/lib/account-deletion/being-deleted";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead, type GroupFixture } from "./conversations-api";

/**
 * Settings, General, with its Delete account section, as a page of its own for
 * delete-account-layout.test.tsx to bundle and load in a browser. `?state=`:
 *
 *  - `blockers`: two organizations stand in the way, one Dana is the only owner of and one she
 *    has to leave;
 *  - `clear` (anything else): nothing stands in the way, and the test opens the dialog;
 *  - `reauthenticate`: as clear, and the server asks her to sign in again when she confirms;
 *  - `incomplete`: as clear, and the deletion stops partway when she confirms (503);
 *  - `deleting`: a deletion of her account stopped partway, and the app is only the page that
 *    says it is being deleted;
 *  - `receipt-finishing`: as deleting, from an OpenBot that keeps a receipt: the page is the
 *    receipt, what is done and what is still being deleted;
 *  - `after-delete`: as clear, and the deletion goes through with its receipt, which opens;
 *  - `receipt`: the receipt page right after deleting, with Done; `receipt-missing`: a receipt's
 *    address with nothing there.
 *
 * The server's answers come from a fetch here, as the API gives them, so nothing is asked of a
 * server.
 */
const state = new URLSearchParams(location.search).get("state") ?? "clear";

setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});
const MINE = {
  organizations: [
    {
      id: "default",
      slug: "dana",
      name: "Dana's organization",
      role: "owner",
      personal: true,
      active: true,
    },
  ],
  canCreate: true,
  nextCursor: null,
};
queryClient.setQueryData(organizationKeys.mine(), {
  ...MINE,
  currentId: "default",
});

const BLOCKERS = [
  {
    organizationId: "org_acme",
    organizationName: "Acme Freight",
    reason: "only_owner",
  },
  {
    organizationId: "org_globex",
    organizationName: "Globex Design Studio",
    reason: "owner_must_leave",
  },
];

/** The organization's members: Priya's account is still being deleted. */
const MEMBERS = [
  ["dana", "Dana Whitfield", "owner", false],
  ["priya", "Priya Raman", "member", true],
  ["sam", "Sam Ortiz", "member", false],
].map(([id, name, role, deactivated], index) => ({
  id,
  email: `${id}@acme.test`,
  name,
  image: null,
  role,
  joinedAt: `2026-11-0${index + 1}T09:00:00.000Z`,
  removable: id !== "dana",
  assignableRoles: id === "dana" ? [] : ["admin"],
  deactivated,
}));

if (state === "deleting" || state === "receipt-finishing") showBeingDeleted();
// Right after deleting from this page: the receipt's Done signs out.
if (state === "receipt") signOutAfterReceipt();

const RECEIPT_ID = "3q2-7wEXAMPLEreceipt0g";

/**
 * A receipt as OpenBot Cloud would answer it: every outcome, an outcome this app doesn't know, a
 * name and a detail long enough to wrap on a phone, and an outside service still finishing.
 */
function receiptFor(finished: boolean) {
  return {
    id: RECEIPT_ID,
    status: finished ? "deleted" : "deleting",
    startedAt: "2026-12-06T18:00:00Z",
    finishedAt: finished ? "2026-12-06T18:00:04Z" : null,
    expiresAt: finished ? "2027-01-05T18:00:04Z" : null,
    systems: [
      {
        system: "account",
        name: "Your OpenBot account",
        outcome: finished ? "deleted" : "pending",
        detail: finished
          ? "Your account, sign-ins and API keys are deleted."
          : "Your account is deleted once everything below is.",
      },
      {
        system: "plan",
        name: "Your plan",
        outcome: "deleted",
        detail: "Your plan is cancelled. You won't be charged again.",
      },
      {
        system: "bots",
        name: "Bots",
        outcome: "deleted",
        detail: "3 Bots only you used are deleted.",
      },
      {
        system: "memory",
        name: "Memory",
        outcome: finished ? "deleted" : "pending",
        detail: finished
          ? "Your memories, Learning and threads are erased."
          : "Erasing your memories, Learning and threads.",
      },
      {
        system: "conversations",
        name: "Conversations",
        outcome: "anonymized",
        detail:
          "Conversations only you were in are deleted. In 2 conversations others are in, what you said stays for them, shown as from Deleted user.",
      },
      {
        system: "connected_apps",
        name: "Apps",
        outcome: "kept",
        detail:
          "Your app connections are ended in OpenBot. Slack may still list OpenBot as allowed. Remove it in its own settings, under Manage apps, then Installed apps, then OpenBot.",
      },
      {
        system: "stripe",
        name: "Stripe (payments)",
        outcome: "kept",
        detail:
          "Customer deleted. Invoices and payments are kept for as long as tax law requires.",
      },
      {
        system: "hubspot",
        name: "HubSpot (email list and support history kept by OpenBot by CopilotKit's sales team)",
        outcome: "pending",
        detail:
          "Asked to delete your contact, its emails and its support tickets. Waiting for HubSpot to confirm.",
      },
      {
        system: "posthog",
        name: "PostHog (product analytics)",
        outcome: "skipped",
        detail: "Not done: this service hasn't been asked to delete your data.",
      },
      {
        system: "archive_vault",
        name: "Archive vault",
        outcome: "sealed",
        detail: "Sealed for 7 days, then destroyed.",
      },
      {
        system: "backups",
        name: "Backups",
        outcome: "kept",
        detail: "Backups keep a copy for up to 35 days, then it's deleted.",
      },
    ],
  };
}

/**
 * A conversation with a Bot that Dana shares with Sam, where Priya said something before she
 * deleted her account: her line stays, with no sender.
 */
const GROUP = "channel_ghost";
const GHOST_GROUP: GroupFixture = {
  bots: [{ id: "research", name: "Research" }],
  people: [
    {
      userId: "dana",
      email: "dana@acme.test",
      name: "Dana Whitfield",
      creator: true,
    },
    {
      userId: "sam",
      email: "sam@acme.test",
      name: "Sam Ortiz",
      creator: false,
    },
  ],
  messages: [
    {
      id: "g-1",
      ownerUserId: "",
      agentId: null,
      text: "Can you pull last quarter's freight costs by lane?",
      status: "completed",
      createdAt: "2026-11-20T09:00:00.000Z",
    },
    {
      id: "g-1:research",
      ownerUserId: "",
      agentId: "research",
      text: "Here are last quarter's freight costs by lane. The Rotterdam lane rose 12%.",
      status: "completed",
      createdAt: "2026-11-20T09:00:30.000Z",
    },
    {
      id: "g-2",
      ownerUserId: "sam",
      agentId: null,
      text: "Thanks. Can you compare that with the quarter before?",
      status: "completed",
      createdAt: "2026-11-24T10:00:00.000Z",
    },
  ],
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (state === "ghost") {
    const answered =
      answerGroupRead(input, init, GROUP, GHOST_GROUP) ??
      answerBotsList(input, init, {
        visible: [{ id: "research", name: "Research", avatarSeed: "research" }],
      }) ??
      approvalInboxResponse(path, {
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
    if (answered) return answered;
  }
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: "dana",
        email: "dana@acme.test",
        name: "Dana Whitfield",
        role: "owner",
      },
    });
  if (path === `${ME_PATH}/instructions`)
    return Response.json({ instructions: "" });
  if (path === `${ME_PATH}/preferences`)
    return Response.json({
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      noticesDue: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    });
  if (path === "/api/v2/people/me/organizations") return Response.json(MINE);
  if (path === "/api/v2/organizations/default/members") {
    const search =
      new URL(String(input), location.origin).searchParams
        .get("search")
        ?.toLowerCase() ?? "";
    return Response.json({
      members: MEMBERS.filter((one) =>
        `${one.name} ${one.email}`.toLowerCase().includes(search),
      ),
      nextCursor: null,
    });
  }
  if (path === "/api/v2/organizations/default/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path.startsWith("/api/v2/account-deletion-receipts/"))
    return path.endsWith(`/${RECEIPT_ID}`)
      ? Response.json(receiptFor(state !== "receipt-finishing"))
      : Response.json(
          {
            type: "https://open.bot/errors/not-found",
            title: "Not found.",
            status: 404,
            detail: "This receipt isn't here. Receipts are kept for 30 days.",
            code: "NOT_FOUND",
            category: "not_found",
            retryable: false,
            requestId: "req_example",
            traceId: "trace_example",
          },
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
  if (path === "/api/v2/people/me/account-deletion" && method === "GET")
    return Response.json(
      state === "deleting"
        ? { status: "deleting", blockers: [] }
        : state === "receipt-finishing"
          ? { status: "deleting", blockers: [], receiptId: RECEIPT_ID }
          : { status: "none", blockers: state === "blockers" ? BLOCKERS : [] },
    );
  if (
    path === "/api/v2/people/me/account-deletion" &&
    method === "POST" &&
    state === "after-delete"
  )
    return Response.json({ status: "deleted", receipt: receiptFor(true) });
  if (
    path === "/api/v2/people/me/account-deletion" &&
    method === "POST" &&
    state === "incomplete"
  )
    return Response.json(
      {
        type: "https://open.bot/errors/account-deletion-incomplete",
        title: "Your account isn't fully deleted yet.",
        status: 503,
        detail:
          "Your account is partly deleted. Try again to finish deleting it.",
        code: "ACCOUNT_DELETION_INCOMPLETE",
        category: "internal",
        retryable: true,
        requestId: "req_example",
        traceId: "trace_example",
      },
      {
        status: 503,
        headers: {
          "content-type": "application/problem+json",
          "retry-after": "1",
        },
      },
    );
  if (path === "/api/v2/people/me/account-deletion" && method === "POST")
    return Response.json(
      {
        type: "https://open.bot/errors/reauthenticate",
        title: "Sign in again.",
        status: 403,
        detail: "To delete your account, sign in again first.",
        code: "REAUTHENTICATE",
        category: "auth",
        retryable: false,
        requestId: "req_example",
        traceId: "trace_example",
      },
      {
        status: 403,
        headers: { "content-type": "application/problem+json" },
      },
    );
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const General = GeneralRoute.options.component as ComponentType;

/** The box that picks somebody from the organization, as the Add people dialog holds it. */
function Picker() {
  return (
    <div className="mx-auto w-full max-w-lg px-4 pt-12">
      <PeopleTypeahead
        label="People to add to Sales"
        onChoose={() => {}}
        unavailable={(person) => (person.id === "dana" ? "In this team" : null)}
      />
    </div>
  );
}

/** The conversation, as Dana reads it. */
function Ghost() {
  return <GroupChat channelId={GROUP} />;
}

const Page =
  state === "members"
    ? OrganizationSettingsPage
    : state === "picker"
      ? Picker
      : state === "ghost"
        ? Ghost
        : General;
/** The receipt page at its address, outside the signed-in app as the app's route has it. */
function Receipt() {
  const { receiptId } = useParams({ strict: false }) as { receiptId: string };
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <DeletionReceiptPage receiptId={receiptId} />
    </div>
  );
}
const opensAt =
  state === "receipt"
    ? `/account-deletion-receipts/${RECEIPT_ID}`
    : state === "receipt-missing"
      ? "/account-deletion-receipts/not-a-receipt"
      : "/";
const rootRoute = createRootRoute({
  component: () => (
    <div className="bg-background text-foreground">
      <ThemeProvider>
        <Outlet />
      </ThemeProvider>
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <BeingDeletedGate>
          <div className="flex h-svh flex-col">
            <Page />
          </div>
        </BeingDeletedGate>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/account-deletion-receipts/$receiptId",
      component: Receipt,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: [opensAt] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
