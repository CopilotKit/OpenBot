import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  DESKTOP_LINK,
  DesktopReturn,
} from "@/components/desktop/desktop-return";
import { authProvidersQueryOptions } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { CONSENT_COUNTDOWN_SECONDS } from "@/lib/plugins/consent-handoff";
import type { RouterContext } from "@/router-context";
import { Route as DesktopReturnRoute } from "@/routes/desktop-return";
import { routeTree } from "@/routeTree.gen";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { connectionsProblem } from "./connections-api";

/**
 * The page an app's sign-in started in OpenBot Desktop comes back to, in the person's own browser.
 *
 * That browser is not the window, and the personal edition only admits requests carrying its
 * install's token, which only the window has. The route reads the public design before sign-in.
 * Once that is known the page asks nothing. It says how sign-in went, counts down so it can
 * be read, then follows `openbot://open` to bring the Desktop
 * window forward, which confirms the account itself when it has the focus again. Loaded in the
 * window itself, it goes to the account's page.
 */

const realFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:57220/" }));
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  setCurrentOrganization("default");
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(() => GlobalRegistrator.unregister());

/** The browser arrives outside the signed-in gate. It has no organization or install token. */
function show(
  app: string | undefined,
  status?: string,
  failure?: { reason: string; code?: string; ref?: string },
  design: "loaded" | "refused" | "current" | "new" = "loaded",
) {
  setCurrentOrganization(undefined);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (design === "loaded")
    queryClient.setQueryData(authProvidersQueryOptions().queryKey, {
      providers: [],
      hosted: false,
      sso: false,
      ssoRequired: false,
      redesign: false,
    });
  const asked: string[] = [];
  const opened: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${String(input)}`);
    if (
      String(input) === DEPLOYMENT_PATH &&
      (design === "new" || design === "current")
    )
      return Response.json({
        ...deploymentBody(),
        redesignBeforeSignIn: design === "new",
      });
    return connectionsProblem(
      403,
      "This OpenBot only answers its own app. Open it from the OpenBot app, or use an API key.",
    );
  }) as unknown as typeof fetch;
  const root = createRootRouteWithContext<RouterContext>()();
  const router = createRouter({
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/desktop-return"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/desktop-return",
        beforeLoad: DesktopReturnRoute.options
          .beforeLoad as unknown as (input: {
          context: RouterContext;
        }) => Promise<void>,
        component: () => (
          <DesktopReturn
            app={app}
            failure={failure}
            openDesktop={(link) => opened.push(link)}
            status={status}
          />
        ),
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/connections/$key",
        component: () => <p>The account's page</p>,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { asked, opened, router, view };
}

test.each(["current", "new", "refused"] as const)(
  "on a fresh browser visit only the public design is read, even when %s",
  async (design) => {
    const { asked, opened, view } = show(
      "composio-gmail",
      "success",
      undefined,
      design,
    );
    await view.findByRole("heading", { name: "Gmail is connected" });
    const card = view.container.querySelector('[data-gate="desktop-return"]');
    expect(card !== null).toBe(design === "new");
    fireEvent.click(view.getByRole("link", { name: "Back to OpenBot now" }));
    expect(opened).toEqual([DESKTOP_LINK]);
    // A refused public read may be repeated with the install cookie. No account,
    // connection or sign-in request is ever made, even on that fallback path.
    expect([...new Set(asked)]).toEqual([`GET ${DEPLOYMENT_PATH}`]);
    if (design !== "refused") expect(asked).toHaveLength(1);
  },
);

test("in the browser, it says the app is connected, counts down, then brings OpenBot Desktop forward", async () => {
  const { asked, opened, view } = show("composio-gmail", "success");

  expect(
    await view.findByRole("heading", { name: "Gmail is connected" }),
  ).toBeTruthy();
  expect(view.getByText("Bots that have Gmail can use it now.")).toBeTruthy();
  // It stays to be read: the countdown starts at 5 and nothing has handed back yet.
  expect(view.getByTestId("return-countdown").textContent).toBe(
    `Back to OpenBot in ${CONSENT_COUNTDOWN_SECONDS}`,
  );
  expect(opened).toEqual([]);

  // At 0 it hands back by itself.
  await waitFor(() => expect(opened).toEqual([DESKTOP_LINK]), {
    timeout: (CONSENT_COUNTDOWN_SECONDS + 2) * 1_000,
  });
  expect(
    view.getByText("OpenBot opens on its own. You can close this tab."),
  ).toBeTruthy();
  expect(asked).toEqual([]);
  expect(
    view.getByRole("link", { name: "Open OpenBot" }).getAttribute("href"),
  ).toBe("openbot://open");
}, 15_000);

test("a sign-in the broker reports as failed says nothing was connected", async () => {
  const { view } = show("composio-slack", "failed");

  expect(
    await view.findByRole("heading", { name: "Couldn't connect Slack" }),
  ).toBeTruthy();
  expect(
    view.getByText("Nothing was connected. You can try again in OpenBot."),
  ).toBeTruthy();
});

/*
 * A sign-in the app itself refused, started in OpenBot Desktop: the server's callback names the step
 * and the app's code. The page says why and waits to be read, where a countdown would hand back
 * before the reason could be read, which is the bare failure this exists to end.
 */
test("a sign-in the app refused says why, with its reference, and waits for the person", async () => {
  const { opened, view } = show("composio-slack", "failed", {
    reason: "refused",
    code: "access_denied",
    ref: "cf_0123456789ab",
  });

  expect(
    await view.findByRole("heading", { name: "Couldn't connect Slack" }),
  ).toBeTruthy();
  expect(view.getByText(/Slack said no/)).toBeTruthy();
  expect(
    view.getByText("Reference cf_0123456789ab (access_denied)"),
  ).toBeTruthy();
  expect(view.queryByTestId("return-countdown")).toBeNull();
  await new Promise((resolve) =>
    setTimeout(resolve, (CONSENT_COUNTDOWN_SECONDS + 1) * 1_000),
  );
  expect(opened).toEqual([]);
  fireEvent.click(view.getByText("Back to OpenBot"));
  expect(opened).toEqual([DESKTOP_LINK]);
}, 15_000);

/*
 * The browser a Desktop sign-in ends in is not the window that started it. Where it is signed in to
 * another account, or the person can't connect the app in the organization they started in, the page
 * says which, and keeps the way back.
 */
test.each([
  ["other-person", /different OpenBot account/],
  ["other-organization", /organization where you started/],
])(
  "a sign-in refused as %s says so and waits, with the way back",
  async (reason, words) => {
    const { opened, view } = show("composio-slack", "failed", { reason });

    expect((await view.findByRole("alert")).textContent).toMatch(words);
    expect(view.queryByTestId("return-countdown")).toBeNull();
    expect(opened).toEqual([]);
    fireEvent.click(view.getByText("Back to OpenBot"));
    expect(opened).toEqual([DESKTOP_LINK]);
  },
);

test("with no app named, Back to OpenBot now hands back at once", async () => {
  const { asked, opened, view } = show(undefined);

  expect(
    await view.findByRole("heading", { name: "Back to OpenBot" }),
  ).toBeTruthy();
  expect(opened).toEqual([]);
  fireEvent.click(view.getByText("Back to OpenBot now"));
  expect(opened).toEqual([DESKTOP_LINK]);
  expect(asked).toEqual([]);
});

/** It renders for a browser nobody is signed in to, so it is not behind sign-in. */
test("the page is not behind sign-in", () => {
  // Only the routes are read; nothing loads, so no context is needed.
  const router = createRouter({ routeTree, context: {} as never });
  const route = router.routesById[
    "/desktop-return" as keyof typeof router.routesById
  ] as { parentRoute?: { id: string } } | undefined;
  expect(route?.parentRoute?.id).toBe("__root__");
  expect(
    router.routesById[
      "/_authed/desktop-return" as keyof typeof router.routesById
    ],
  ).toBeUndefined();
});

test("in the Desktop window itself, it goes to the account's page", async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async () => null,
    transformCallback: () => 0,
  };
  const { opened, router, view } = show("gmail");

  expect(await view.findByText("The account's page")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/connections/gmail");
  expect(opened).toEqual([]);
});
