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
import {
  IconBolt,
  IconBrain,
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
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  organizationKeys,
  type ReceivedInvitation,
} from "@/lib/organizations/queries";
import { useSettingsLauncher } from "@/lib/settings-launcher";
import { usageSearch } from "@/lib/token-usage/view";
import { queryClient } from "@/query-client";

/**
 * Settings in the new design, for settings-frame-layout.test.tsx to load in a browser: the app's
 * frame with Settings' navigation, General (the design's "settings" scene, and on a phone its
 * "mobileAccount" list) and Admin settings (its "admin" scene) with its search. Every part is the
 * app's own component; the server answers nothing, and the person is an admin of "Northstar".
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  // A sign-in to end, so Sign out is offered.
  localEvaluation: false,
  edition: "team",
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "admin",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [
    { id: "default", name: "Northstar" },
    { id: "own", name: "Avery's organization", personal: true },
  ],
});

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
    <PageShell title="Notifications">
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
const frame = createRoute({
  getParentRoute: () => rootRoute,
  id: "frame",
  component: SettingsFrame,
});
// A page with nothing of its own to show draws just its title (its address), so it can be opened.
const page = (path: string, component: () => React.ReactNode = Titled(path)) =>
  createRoute({ getParentRoute: () => frame, path, component });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: Home,
    }),
    frame.addChildren([
      page("/settings", General),
      page("/admin", Admin),
      page("/settings/notifications", SectionFirst),
      page("/settings/import", NoticeFirst),
      page("/settings/profile", Titled("Your profile")),
      page("/settings/help", Titled("Help")),
      page("/settings/vault"),
      page("/settings/organization"),
      page("/settings/usage", UsageWithAction),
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
