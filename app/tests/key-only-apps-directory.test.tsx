import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Route as ComposioRoute } from "@/routes/_authed/admin/plugins/composio";
import { answerAppsApi, type TodayDirectoryApp } from "./apps-api";
import captured from "./fixtures/composio-key-apps.json";

/**
 * THE DIRECTORY SAYS WHICH APPS TAKE A KEY, BEFORE ANYBODY PRESSES ADD OR CONNECT.
 *
 * Reported from OpenBot Desktop 0.3.3: a person browsing for apps expected a sign-in and kept
 * meeting a key form at Connect. Most of the catalogue has no sign-in, so the form is right; the
 * surprise is the bug. A key app's row now says "Needs a key from 1Password", and apps you sign in
 * to are listed first.
 *
 * The rows are Composio's own catalogue answer, captured read-only on 2026-11-08. Each one's
 * `connection` is the server's verdict for that exact row: HubSpot and Gmail sign in, 1Password,
 * PostHog, Fireflies and Pipedrive take a key.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/**
 * The name the server gives each captured row, read off its own naming when this fixture was
 * recorded: 1Password arrives as its brand spells it and not as Composio's "1password".
 */
const NAME: Record<string, string> = {
  hubspot: "HubSpot",
  gmail: "Gmail",
  _1password: "1Password",
  posthog: "PostHog",
  fireflies: "Fireflies",
  pipedrive: "Pipedrive",
};

const VERDICT: Record<string, TodayDirectoryApp["connection"]["kind"]> = {
  hubspot: "consent",
  gmail: "consent",
  _1password: "fields",
  posthog: "fields",
  fireflies: "fields",
  pipedrive: "fields",
};

/** The captured rows, as the server projected them for the directory. */
function directory(): TodayDirectoryApp[] {
  return captured.catalogue.map((row) => ({
    slug: row.slug,
    name: NAME[row.slug] ?? row.name,
    description: row.meta.description,
    logo: null,
    categories: [],
    actionCount: row.meta.tools_count,
    classifiedCount: null,
    permissionCount: null,
    scopedActionCount: null,
    connection: { kind: VERDICT[row.slug] ?? "unsupported" },
    enabled: false,
  }));
}

const originalOptions = { ...ComposioRoute.options };
afterEach(() => {
  Object.assign(ComposioRoute.options, originalOptions);
});

function renderDirectory() {
  const rootRoute = createRootRoute({ component: Outlet });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const adminRoute = createRoute({
    path: "/admin",
    getParentRoute: () => authedRoute,
    component: Outlet,
  });
  const pluginsRoute = createRoute({
    path: "/plugins/",
    getParentRoute: () => adminRoute,
    component: () => <p>the plugins index</p>,
  });
  const wired = (
    ComposioRoute as unknown as {
      update: (options: unknown) => typeof ComposioRoute;
    }
  ).update({
    id: "/plugins/composio",
    path: "/plugins/composio",
    getParentRoute: () => adminRoute,
  });
  const tree = rootRoute.addChildren([
    authedRoute.addChildren([adminRoute.addChildren([pluginsRoute, wired])]),
  ]);
  const router = createRouter({
    routeTree: tree,
    history: createMemoryHistory({
      initialEntries: ["/admin/plugins/composio"],
    }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

function stubFetch(apps: TodayDirectoryApp[], pageSize?: number) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const answered = answerAppsApi(input, init, {
      directory: apps,
      composioConfigured: true,
      provider: "composio",
      pageSize,
    });
    if (answered) return answered;
    return new Response(JSON.stringify({ connections: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

test("a key-only app says it needs a key before Add, and a sign-in app does not", async () => {
  stubFetch(directory());
  const view = renderDirectory();

  const onePassword = await view.findByTestId("directory-_1password");
  expect(onePassword.textContent).toContain("Needs a key from 1Password");
  // Composio's catalogue spells it "1password"; the row never does.
  expect(onePassword.textContent).not.toContain("1password");
  expect((await view.findByTestId("directory-posthog")).textContent).toContain(
    "Needs a key from PostHog",
  );

  // HubSpot also takes a key, but it has a sign-in, and that is how it connects.
  const hubspot = await view.findByTestId("directory-hubspot");
  expect(hubspot.textContent).not.toContain("Needs a key");
  expect(
    (await view.findByTestId("directory-gmail")).textContent,
  ).not.toContain("Needs a key");

  // The page never names the broker.
  expect(view.container.textContent ?? "").not.toMatch(/composio/i);
});

/*
 * The directory is read a page at a time, the next when the end of the list comes into view. Two to
 * a page puts the captured rows on three pages: in a window tall enough to show the end of each
 * page as it lands, the screen reads on until all six are listed, and the order holds across pages,
 * since the server answers them in the order the screen draws.
 */
for (const pageSize of [undefined, 2]) {
  test(`apps you sign in to are listed ahead of apps that need a key (${pageSize ? `${pageSize} to a page` : "one page"})`, async () => {
    stubFetch(directory(), pageSize);
    const restore = endAlwaysInView();
    try {
      await expectSignInAppsFirst(renderDirectory());
    } finally {
      restore();
    }
  });
}

test("two to a page, the first page is drawn on its own, counted as the whole directory", async () => {
  stubFetch(directory(), 2);
  const view = renderDirectory();
  await view.findByTestId("directory-hubspot");
  const order = Array.from(
    view.container.querySelectorAll("[data-testid^='directory-']"),
  ).map((row) => row.getAttribute("data-testid"));
  expect(order).toEqual([
    "directory-gmail",
    "directory-hubspot",
    "directory-more",
  ]);
  expect(
    view.getByText("6 connectors. Search by name to narrow them."),
  ).toBeTruthy();
});

/**
 * A window where whatever is observed is in view at once, as the end of a short list is on a tall
 * screen. Answers each `observe` as a browser does when the element is already showing.
 */
function endAlwaysInView(): () => void {
  const original = globalThis.IntersectionObserver;
  class InView {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() =>
        this.callback(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        ),
      );
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  globalThis.IntersectionObserver =
    InView as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = original;
  };
}

async function expectSignInAppsFirst(view: ReturnType<typeof renderDirectory>) {
  await view.findByTestId("directory-_1password");
  await waitFor(() => {
    const order = Array.from(
      view.container.querySelectorAll("[data-testid^='directory-']"),
    ).map((row) => row.getAttribute("data-testid"));
    expect(order).toEqual([
      "directory-gmail",
      "directory-hubspot",
      "directory-_1password",
      "directory-fireflies",
      "directory-pipedrive",
      "directory-posthog",
    ]);
  });
}
