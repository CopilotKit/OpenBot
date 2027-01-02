import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { AdminSection } from "@/components/admin/admin-sections";
import { NotificationsChecksRows } from "@/components/checks-across-bots/notifications-rows";
import {
  IconBolt,
  IconBrain,
  IconChartBar,
  IconKey,
  IconPlug,
  IconShieldCheck,
  IconUsers,
} from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-parts";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { AdminSettingsIndex } from "@/components/settings-frame/admin-index";
import { GeneralRows } from "@/components/settings-frame/general-rows";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { SwitchOrganizationPage } from "@/components/settings-frame/switch-organization-page";
import { ThemeProvider } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsagePage } from "@/components/usage/usage-report";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { type AppAccessInbox, appAccessKeys } from "@/lib/app-access/queries";
import { authKeys } from "@/lib/auth/queries";
import { type BotAdminSummary, botAdminKeys } from "@/lib/bot-admin/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  ONLY_ORGANIZATION,
  organizationKeys,
  type ReceivedInvitation,
} from "@/lib/organizations/queries";
import { type PlanStatus, planKeys } from "@/lib/plan/queries";
import { useSettingsLauncher } from "@/lib/settings-launcher";
import {
  type SetupChecklist,
  type SetupRow,
  setupKeys,
} from "@/lib/setup/queries";
import { usageSearch } from "@/lib/token-usage/view";
import { queryClient } from "@/query-client";
import { Route as Help } from "@/routes/_authed/settings/help";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { OrganizationsServed } from "./organizations-served";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * Settings in the new design, for settings-frame-layout.test.tsx to load in a browser: the app's
 * frame with Settings' navigation, General (the design's "settings" scene, and on a phone its
 * "mobileAccount" list) and Admin settings (its "admin" scene) with its search. Every part is the
 * app's own component; the server answers nothing, and the person is an admin of "Northstar".
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

/*
 * Who is looking, from the address's `as`: an admin of Northstar on a server that keeps token counts
 * (none given); `personal`, the personal edition, with no organization; `no-tokens`, a server that
 * keeps no token counts; `alone`, a member running OpenBot on their own computer (local evaluation).
 */
const as = new URLSearchParams(location.search).get("as");

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  // Only the person on their own computer runs locally; everyone else has a sign-in to end.
  localEvaluation: as === "alone",
  edition: as === "personal" ? "personal" : "team",
  tokenUsage: as !== "no-tokens",
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: as === "alone" ? "member" : "admin",
});
/*
 * The person's organizations: Northstar, where they're an admin and work to start with, and their
 * own. The server's list names the one it works in, which a switch changes (below).
 */
let workingIn = "default";
const ORGANIZATIONS = new OrganizationsServed(
  () =>
    as === "personal"
      ? []
      : [
          { id: "default", name: "Northstar", role: "admin" },
          {
            id: "own",
            name: "Avery's organization",
            personal: true,
            role: "owner",
          },
        ],
  {
    active: () => workingIn,
    // The personal edition serves one organization without listing it (ownOrganizations).
    others: as === "personal" ? [ONLY_ORGANIZATION] : [],
  },
);
queryClient.setQueryData(organizationKeys.mine(), {
  ...ORGANIZATIONS.page(),
  currentId: workingIn,
});

// Setup: two rows that need setup and say how, one ready. Two to fix.
const setupRow = (
  id: SetupRow["id"],
  status: SetupRow["status"],
): SetupRow => ({
  id,
  scope: "deployment",
  title: id,
  required: false,
  status,
  ready: status === "ready",
  detail: "",
  fix:
    status === "ready"
      ? null
      : { kind: "page", label: "Open", path: "/admin/providers" },
});
queryClient.setQueryData(setupKeys.checklist(), {
  audience: "admin",
  rows: [
    setupRow("model", "needs_setup"),
    setupRow("computer", "needs_setup"),
    setupRow("chat", "ready"),
  ],
} satisfies SetupChecklist);

// Admin settings' counts: six Bots, two connector requests waiting.
queryClient.setQueryData(botAdminKeys.summary("default", 30), {
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-31T00:00:00Z",
  days: 30,
  totals: {
    bots: 6,
    activeBots: 4,
    conversations: 40,
    previousConversations: 30,
    people: 5,
    members: 9,
  },
  bots: [],
} satisfies BotAdminSummary);
queryClient.setQueryData(appAccessKeys.inbox(), {
  requests: [],
  counts: { total: 2, byApp: { slack: 2 } },
} satisfies AppAccessInbox);

// The plan: OpenBot Cloud, on the free runs, 212 of 500 used. Kept fresh: the page's server answers
// not found, which the plan's read takes as no plan needed.
queryClient.setQueryDefaults(planKeys.current(), {
  staleTime: Number.POSITIVE_INFINITY,
});
queryClient.setQueryData(planKeys.current(), {
  required: true,
  status: "free",
  freeRunsUsedPercent: 42,
  freeRunsUsed: 212,
  freeRunsLimit: 500,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
} satisfies PlanStatus);

// Invitations to the person: one waiting for an answer, one that ran out. Only the waiting one counts.
const invitation = (id: string, status: string) =>
  ({
    id,
    organization: { id: `org-${id}`, name: "Acme" },
    role: "member",
    status,
    invitedBy: { name: "Sam", email: "sam@acme.example" },
  }) as unknown as ReceivedInvitation;
queryClient.setQueryData(organizationKeys.invitations(), [
  invitation("i1", "pending"),
  invitation("i2", "expired"),
]);

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  // The new organization asks for its own design before it can show Settings.
  if (
    /^\/api\/v2\/organizations\/(own|default)\/deployment$/.test(url.pathname)
  )
    return Response.json({
      ...getGetDeploymentResponseMock(),
      edition: "team",
      redesign: true,
      localEvaluation: false,
    });
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  // Switching organization: the server works in the one asked for, and its list says so.
  if (url.pathname === "/api/auth/organization/set-active") {
    const body =
      input instanceof Request ? await input.text() : String(init?.body ?? "");
    workingIn = JSON.parse(body).organizationId;
    return Response.json({});
  }
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const SECTIONS: AdminSection[] = [
  {
    title: "Bots",
    items: [
      {
        title: "Bots",
        description: "Every Bot in the organization.",
        icon: IconBolt,
        linkOptions: { to: "/bot-admin" },
      },
    ],
  },
  {
    title: "Connectors",
    items: [
      {
        title: "Connectors",
        description: "The apps Bots may use.",
        icon: IconPlug,
        linkOptions: { to: "/admin/plugins" },
      },
    ],
  },
  {
    title: "Activity",
    items: [
      {
        title: "Usage",
        description: "How many tokens people, teams, Bots and models used.",
        icon: IconChartBar,
        linkOptions: { to: "/admin/usage" },
      },
    ],
  },
  {
    title: "Organization",
    items: [
      {
        title: "People",
        description: "Who is in the organization.",
        icon: IconUsers,
        linkOptions: { to: "/admin/people" },
      },
      {
        title: "Permissions",
        description: "What each role may do.",
        icon: IconKey,
        linkOptions: { to: "/admin/permissions" },
      },
      {
        title: "Boundaries",
        description: "What no Bot may do.",
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/boundaries" },
      },
      {
        title: "AI providers",
        description: "The AI Bots run on.",
        icon: IconBrain,
        linkOptions: { to: "/admin/providers" },
      },
    ],
  },
];

function General() {
  return (
    <PageShell phoneTitle="Settings" title="General">
      <GeneralRows />
      <PageSection title="Usage data">
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Share usage data</ItemTitle>
              <ItemDescription>Helps make OpenBot better.</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch aria-label="Share usage data" defaultChecked />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
      <PageSection title="Your name">
        <Field>
          <FieldLabel htmlFor="name">Name</FieldLabel>
          <Input defaultValue="Avery Chen" id="name" />
        </Field>
      </PageSection>
      {/* A text box with what went wrong under it, and a delete: today's primitives, as pages draw them. */}
      <PageSection title="Standing instructions">
        <Field data-invalid>
          <FieldLabel htmlFor="instructions">Instructions</FieldLabel>
          <Textarea aria-invalid id="instructions" />
          <FieldError>Say what your Bots should always do.</FieldError>
        </Field>
        <Button variant="destructive">Delete instructions</Button>
      </PageSection>
    </PageShell>
  );
}

function Admin() {
  return (
    <PageShell title="Admin settings">
      <AdminSettingsIndex organizationName="Northstar" sections={SECTIONS} />
    </PageShell>
  );
}

/** A page that starts with a titled section, as Every Bot and most Settings pages do. */
function SectionFirst() {
  return (
    <PageShell title="Every Bot">
      <PageSection title="Delivery">
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Email</ItemTitle>
            </ItemContent>
          </Item>
        </PageRows>
      </PageSection>
    </PageShell>
  );
}

/** A page that starts with a notice carrying today's own margin, then a section. */
function NoticeFirst() {
  return (
    <PageShell title="Import">
      <div className="mt-6 rounded-md border p-3" role="note">
        An import is running.
      </div>
      <PageSection title="Import from">
        <PageEmpty>Nothing imported yet.</PageEmpty>
      </PageSection>
    </PageShell>
  );
}

/**
 * Notifications' head in the new design: A5/S4's rows, the ones its page draws first. (The page's
 * own file reaches code only Vite builds, so its head is drawn here in the page's frame.)
 */
function NotificationsPage() {
  return (
    <PageShell title="Notifications">
      <NotificationsChecksRows />
    </PageShell>
  );
}

/** Pages opened from General, under it in the navigation. */
const Titled = (title: string) => () => (
  <PageShell title={title}>{null}</PageShell>
);

/** Usage as the app draws it: a page whose head has an action, Export CSV. */
function UsageWithAction() {
  return (
    <UsagePage onSearch={() => {}} scope="mine" search={usageSearch({})} />
  );
}

/**
 * Home, where Settings is opened from: its launcher, an inert box focus must skip, and the message
 * box. With sessionStorage's `launcher` at "once", the launcher is gone after it is used, so what
 * gets focus back is the fallback.
 */
function Home() {
  const gone = sessionStorage.getItem("launcher") === "used";
  // The app's pages are drawn in the new design's frame too, which marks the page as it does.
  useEffect(() => {
    document.documentElement.dataset.redesign = "";
  }, []);
  return (
    <main>
      {gone ? null : (
        <Link
          onClick={() => {
            if (sessionStorage.getItem("launcher") === "once")
              sessionStorage.setItem("launcher", "used");
          }}
          to="/settings"
        >
          Open settings
        </Link>
      )}
      <div inert>
        <textarea aria-label="Inert box" />
      </div>
      <textarea aria-label="Message" />
    </main>
  );
}

function Root() {
  useSettingsLauncher();
  return <Outlet />;
}

const rootRoute = createRootRoute({ component: Root });
// Settings' own pages sit in the settings layout under its real id, drawn as the frame; the rest
// sit in the same frame of the fixture's own.
const frame = createRoute({
  getParentRoute: () => rootRoute,
  id: "frame",
  component: SettingsFrame,
});
// A page with nothing of its own to show draws just its title (its address), so it can be opened.
const page = (path: string, component: () => React.ReactNode = Titled(path)) =>
  createRoute({ getParentRoute: () => frame, path, component });
/** A page under Settings, at `path` beneath /settings. */
const setting = (
  path: string,
  component: () => React.ReactNode = Titled(`/settings${path}`),
) => under(SettingsRoute, { path, component });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: Home,
    }),
    real(SettingsRoute, { component: SettingsFrame }),
    setting("/", General),
    setting("/every-bot", SectionFirst),
    setting("/notifications", NotificationsPage),
    setting("/import", NoticeFirst),
    under(SettingsRoute, {
      path: "/profile",
      // A lazy page can resolve after the address has changed and the old page has painted.
      loader: async () => {
        if (sessionStorage.getItem("delay-profile"))
          await fetch("/profile-ready");
      },
      component: Titled("Your profile"),
    }),
    // Help as the app draws it.
    real(Help),
    setting("/vault"),
    setting("/organization"),
    setting("/organizations", SwitchOrganizationPage),
    setting("/usage"),
    setting("/usage/tokens", UsageWithAction),
    setting("/billing"),
    setting("/setup"),
    setting("/components-gallery"),
    frame.addChildren([
      page("/admin", Admin),
      page("/admin/usage"),
      page("/admin/plugins"),
      page("/admin/people"),
      page("/admin/permissions"),
      page("/admin/boundaries"),
      page("/admin/providers"),
      page("/artifacts"),
      page("/bots"),
      page("/bot-admin"),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
