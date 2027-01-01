import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { Route as SignRoute } from "@/routes/sign";
import { ME_PATH, meResponse, PEOPLE_PATH, personBody } from "./accounts-api";
import { OrganizationsServed } from "./organizations-served";

/**
 * The sign-in screen and Admin's People page, as a page of its own for
 * sign-in-with-apple-layout.test.tsx to bundle and load in a browser.
 *
 * `?screen=sign&providers=google,apple` draws the sign-in screen offering those, in that order;
 * `&sso=required` draws it where an admin requires SSO, with the providers behind Admin sign-in.
 * `?screen=people` draws People, with somebody who signed in with Apple. What the server would
 * answer is in the query cache before the page draws, or answered by a fetch here as the API gives
 * it, so nothing is asked of a server.
 */
const search = new URLSearchParams(location.search);
const screen = search.get("screen") ?? "sign";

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

const ssoRequired = search.get("sso") === "required";
queryClient.setQueryData(authKeys.providers(), {
  providers: (search.get("providers") ?? "").split(",").filter(Boolean),
  hosted: false,
  sso: ssoRequired,
  ssoRequired,
});

const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "default",
      slug: "acme",
      name: "Acme Freight",
      role: "admin",
      personal: false,
    },
  ],
  { canCreate: true },
);
queryClient.setQueryData(organizationKeys.mine(), {
  ...ORGANIZATIONS.page(),
  currentId: "default",
});

const dana = {
  id: "dana",
  email: "dana@acme.test",
  name: "Dana Whitfield",
  role: "admin" as const,
};
const people = [
  { ...dana, providers: ["google"] },
  {
    id: "sam",
    email: "sam@privaterelay.appleid.com",
    name: "Sam Ortiz",
    role: "member" as const,
    providers: ["apple"],
  },
  {
    id: "lee",
    email: "lee@acme.test",
    role: "member" as const,
    providers: ["microsoft", "okta"],
  },
];

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  if (path === ME_PATH) return meResponse({ user: dana });
  if (path === PEOPLE_PATH)
    return Response.json({
      people: people.map(({ providers, ...one }) => ({
        ...personBody(one),
        providers,
        lastSignedInAt: "2026-11-30T09:00:00.000Z",
      })),
      nextCursor: null,
    });
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const root = createRootRoute({ component: Outlet });
const routes: AnyRoute[] = [];
if (screen === "people") {
  const People = PeopleRoute.options.component as () => React.JSX.Element;
  routes.push(
    createRoute({
      getParentRoute: () => root,
      path: "/",
      component: () => (
        <div className="h-svh overflow-auto bg-background text-foreground">
          <People />
        </div>
      ),
    }) as unknown as AnyRoute,
  );
} else {
  // The screen itself, without the gate in front of it that asks the server who is signed in.
  const sign = SignRoute.options as unknown as Record<string, unknown>;
  routes.push(
    createRoute({
      getParentRoute: () => root,
      path: "/sign",
      ...{ validateSearch: sign.validateSearch, component: sign.component },
    } as never) as unknown as AnyRoute,
  );
}
const router = createRouter({
  routeTree: root.addChildren(routes),
  history: createMemoryHistory({
    initialEntries: [screen === "people" ? "/" : "/sign"],
  }),
});

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <div className="bg-background text-foreground">
        <RouterProvider router={router as never} />
      </div>
    </QueryClientProvider>,
  );
