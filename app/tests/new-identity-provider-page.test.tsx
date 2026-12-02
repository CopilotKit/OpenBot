import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  isRedirect,
  type RouteComponent,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as IdentityProvidersRoute } from "@/routes/_authed/admin/identity-providers";
import { Route as NewIdentityProviderRoute } from "@/routes/_authed/admin/identity-providers_.new";
import { settleReactWork } from "./settle-react-work";

/**
 * Adding an identity provider is a screen of its own, `/admin/identity-providers/new`, not a dialog
 * over the list (`openbot-screen-layout`, Procedure 5). The list's Add a provider opens it; the screen
 * sends the same registration the dialog did and goes back to the list once it lands.
 */

const PROVIDERS_PATH = "/api/v2/organizations/default/identity-providers";
const TEAM = {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  authProviders: ["google"],
  ssoConfigured: false,
  ssoRequired: false,
};

const originalFetch = globalThis.fetch;
let posted: unknown[] = [];
let keys: (string | null)[] = [];
let refuse: { status: number; detail: string } | undefined;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://127.0.0.1:3010",
      );
      if (url.pathname !== PROVIDERS_PATH)
        return Response.json({ error: "not served" }, { status: 404 });
      const method = input instanceof Request ? input.method : init?.method;
      if (method === "POST") {
        const body =
          input instanceof Request ? await input.text() : String(init?.body);
        posted.push(JSON.parse(body));
        keys.push(
          new Headers(
            input instanceof Request ? input.headers : init?.headers,
          ).get("idempotency-key"),
        );
        if (refuse)
          return new Response(
            JSON.stringify({
              type: "https://open.bot/errors/validation-failed",
              title: "Validation failed.",
              code: "VALIDATION_FAILED",
              retryable: false,
              ...refuse,
            }),
            {
              status: refuse.status,
              headers: { "content-type": "application/problem+json" },
            },
          );
        const sent = JSON.parse(body) as Record<string, string>;
        return Response.json(
          {
            id: sent.id,
            issuer: sent.issuer,
            domain: sent.domain,
            protocol: sent.protocol,
            registeredBy: "admin",
            deployment: false,
          },
          { status: 201 },
        );
      }
      return Response.json({ identityProviders: [], nextCursor: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  appQueryClient.clear();
  posted = [];
  keys = [];
  refuse = undefined;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The list and the Add screen at their Admin addresses, opened at `at`. */
function draw(at: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), TEAM);
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        path: "/admin/identity-providers",
        getParentRoute: () => root,
        component: () => <p>The list</p>,
      }),
      createRoute({
        path: "/admin/identity-providers/new",
        getParentRoute: () => root,
        component: NewIdentityProviderRoute.options.component as RouteComponent,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the list's Add a provider opens the Add screen, with no dialog over the list", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), TEAM);
  const root = createRootRoute({
    component: IdentityProvidersRoute.options.component as RouteComponent,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByText("No identity providers yet");
  const adds = view.getAllByText("Add a provider");
  // The header's and the empty state's, each a link to the screen.
  expect(adds).toHaveLength(2);
  for (const add of adds)
    expect(add.closest("a")?.getAttribute("href")).toBe(
      "/admin/identity-providers/new",
    );
  expect(view.queryByRole("dialog")).toBeNull();
});

test("an OIDC provider is registered with the fields the dialog had, and the screen goes back to the list", async () => {
  const view = draw("/admin/identity-providers/new");
  await view.findByRole("heading", { name: "Add identity provider" });
  // Back to the list, and Cancel goes there too.
  for (const back of ["Identity providers", "Cancel"])
    expect(view.getByText(back).closest("a")?.getAttribute("href")).toBe(
      "/admin/identity-providers",
    );

  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "OIDC" }));
  await user.type(view.getByLabelText("Name"), "acme-okta");
  await user.type(view.getByLabelText("Email domain"), "acme.com");
  await user.type(view.getByLabelText("Issuer"), "https://acme.okta.com");
  await user.type(view.getByLabelText("Client ID"), "client-1");
  await user.type(view.getByLabelText("Client secret"), "shh");
  await user.click(view.getByRole("button", { name: "Add provider" }));

  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toEqual({
    id: "acme-okta",
    protocol: "oidc",
    domain: "acme.com",
    issuer: "https://acme.okta.com",
    clientId: "client-1",
    clientSecret: "shh",
  });
  expect(keys[0]).toBeTruthy();
  expect(await view.findByText("The list")).toBeTruthy();
});

test("a refused registration says why and keeps the screen as it was", async () => {
  refuse = {
    status: 422,
    detail:
      "That metadata isn't valid SAML. Ask your identity team for it again.",
  };
  const view = draw("/admin/identity-providers/new");
  await view.findByRole("heading", { name: "Add identity provider" });

  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Name"), "acme-okta");
  await user.type(view.getByLabelText("Email domain"), "acme.com");
  await user.type(view.getByLabelText("Issuer"), "https://acme.okta.com");
  await user.type(
    view.getByLabelText("Sign-on URL"),
    "https://acme.okta.com/sso/saml",
  );
  await user.type(view.getByLabelText("Metadata XML"), "not xml");
  await user.click(view.getByRole("button", { name: "Add provider" }));

  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("That metadata isn't valid SAML.");
  expect(posted[0]).toMatchObject({ id: "acme-okta", protocol: "saml" });
  expect(view.queryByText("The list")).toBeNull();
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "acme-okta",
  );
});

describe("an old link to Add identity provider", () => {
  const beforeLoad = NewIdentityProviderRoute.options.beforeLoad as (
    match: unknown,
  ) => Promise<unknown>;

  function withDeployment(hostedSignIn: boolean) {
    const queryClient = new QueryClient();
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      ...TEAM,
      hostedSignIn,
    });
    return { context: { queryClient } };
  }

  test("lands on the Admin overview on OpenBot by CopilotKit, as the list does", async () => {
    const thrown = await beforeLoad(withDeployment(true)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isRedirect(thrown)).toBe(true);
    expect((thrown as { options: { to: string } }).options.to).toBe("/admin");
  });

  test("opens the screen on a self-hosted OpenBot", async () => {
    await expect(beforeLoad(withDeployment(false))).resolves.toBeUndefined();
  });
});
