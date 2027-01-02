import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BeingDeletedGate } from "@/components/auth/being-deleted-page";
import { GroupChat } from "@/components/channels/group-chat";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { ThemeProvider } from "@/components/theme-provider";
import { showBeingDeleted } from "@/lib/account-deletion/being-deleted";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead, type GroupFixture } from "./conversations-api";
import { OrganizationsServed } from "./organizations-served";
import { real, routeTreeWith } from "./real-route-ids";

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
 *  - `after-delete`: as clear, and the deletion goes through when she confirms: the app is only
 *    the page that says her account is deleted.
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
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "default",
      slug: "dana",
      name: "Dana's organization",
      role: "owner",
      personal: true,
    },
  ],
  { canCreate: true },
);
queryClient.setQueryData(organizationKeys.mine(), {
  ...ORGANIZATIONS.page(),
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

if (state === "deleting") showBeingDeleted();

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
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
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
  if (path === "/api/v2/people/me/account-deletion" && method === "GET")
    return Response.json(
      state === "deleting"
        ? { status: "deleting", blockers: [] }
        : { status: "none", blockers: state === "blockers" ? BLOCKERS : [] },
    );
  // Deleted, answered as a server from 1.2.13 answers it, with a receipt the app doesn't show.
  if (
    path === "/api/v2/people/me/account-deletion" &&
    method === "POST" &&
    state === "after-delete"
  )
    return Response.json({
      status: "deleted",
      receipt: {
        id: "3q2-7wEXAMPLEreceipt0g",
        status: "deleted",
        startedAt: "2026-12-06T18:00:00Z",
        finishedAt: "2026-12-06T18:00:04Z",
        expiresAt: "2027-01-05T18:00:04Z",
        systems: [
          {
            system: "account",
            name: "Your OpenBot account",
            outcome: "deleted",
            detail: "Your account, sign-ins and API keys are deleted.",
          },
        ],
      },
    });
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

const Other =
  state === "members"
    ? OrganizationSettingsPage
    : state === "picker"
      ? Picker
      : state === "ghost"
        ? Ghost
        : null;
const rootRoute = createRootRoute({
  component: () => (
    <div className="bg-background text-foreground">
      <ThemeProvider>
        <BeingDeletedGate>
          <div className="flex h-svh flex-col">
            <Outlet />
          </div>
        </BeingDeletedGate>
      </ThemeProvider>
    </div>
  ),
});
// Settings' General is the real page at its own address; the other states are drawn at /.
const router = createRouter({
  routeTree: routeTreeWith(rootRoute, [
    Other
      ? createRoute({
          getParentRoute: () => rootRoute,
          path: "/",
          component: Other,
        })
      : real(GeneralRoute),
  ]),
  history: createMemoryHistory({
    initialEntries: [Other ? "/" : "/settings"],
  }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
