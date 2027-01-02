import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { BotBrowserSignIns } from "@/components/bot-profile/browser-sign-ins";
import { Toaster } from "@/components/ui/toast";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The sites a person signed a Bot's browser in to, on the Bot's Computer page, each with Sign out.
 *
 * Sam (8 December) signed his Bot in to a site so it could read a page behind his sign-in. The Bot's
 * browser keeps that sign-in for later conversations, and nothing showed which sites it was signed
 * in to or let him take one back without clearing the whole browser.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setCurrentOrganization("default");
});
// The app's own settings, with no retry; the preload puts them back after each test.
beforeEach(() => {
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT = "research-bot";
const LIST = `/api/v2/organizations/default/computers/${BOT}/browser/sign-ins`;
const SIGN_OUT = `${LIST}/sign-out`;
const THIS_YEAR = new Date().getFullYear();
const HUBSPOT = {
  site: "https://app-na2.hubspot.com",
  signedInAt: `${THIS_YEAR}-12-08T16:20:00Z`,
};
const NOTION = {
  site: "https://www.notion.so",
  signedInAt: `${THIS_YEAR}-12-01T09:00:00Z`,
};

/** Every write the page sent: its path, body and Idempotency-Key. */
const writes: { path: string; body: unknown; key: string | null }[] = [];
/** Every read of the list. */
let reads = 0;

/** The API: the deployment answer, and this person's sign-ins to the Bot, which Sign out takes from. */
function serving(
  sites: (typeof HUBSPOT)[],
  { offered = true, refuse }: { offered?: boolean; refuse?: string } = {},
) {
  let signedIn = [...sites];
  writes.length = 0;
  reads = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      if (path === DEPLOYMENT_PATH)
        return Response.json({
          edition: "team",
          botComputers: true,
          ...(offered ? { botBrowserSignIns: true } : {}),
        });
      if (path === LIST && method === "GET") {
        reads += 1;
        return Response.json({ signIns: signedIn });
      }
      if (path === SIGN_OUT && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { site: string };
        writes.push({
          path,
          body,
          key: new Headers(init?.headers).get("Idempotency-Key"),
        });
        if (refuse)
          return Response.json(
            {
              type: "about:blank",
              title: "Conflict",
              status: 409,
              detail: refuse,
            },
            {
              status: 409,
              headers: { "Content-Type": "application/problem+json" },
            },
          );
        signedIn = signedIn.filter((signIn) => signIn.site !== body.site);
        return Response.json({ signIns: signedIn });
      }
      return Response.json({ detail: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** The Bot's Computer page's Signed in section, under the app's providers and a router. */
function open() {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`/bots/${BOT}/computer`] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/bots/$agentId/computer",
        component: () => (
          <main>
            <h1>Computer</h1>
            <BotBrowserSignIns agentId={BOT} />
          </main>
        ),
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <Toaster>
          <RouterProvider router={router as never} />
        </Toaster>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const row = (view: ReturnType<typeof render>, site: string) =>
  view.container.querySelector(`[data-site="${site}"]`) as HTMLElement | null;

test("the sites this Bot is signed in to are listed, newest first, each with when", async () => {
  serving([HUBSPOT, NOTION]);
  const view = open();
  await view.findByText("Signed in");
  await view.findByText("app-na2.hubspot.com");
  const hosts = [...view.container.querySelectorAll("[data-site]")].map(
    (element) => element.getAttribute("data-site"),
  );
  expect(hosts).toEqual([HUBSPOT.site, NOTION.site]);
  const day = new Date(HUBSPOT.signedInAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  expect(
    within(row(view, HUBSPOT.site) as HTMLElement).getByText(
      `Signed in ${day}`,
    ),
  ).toBeTruthy();
  expect(view.getByText("www.notion.so")).toBeTruthy();
});

test("Sign out signs the Bot out of that site, the row goes, and a toast says so", async () => {
  serving([HUBSPOT, NOTION]);
  const view = open();
  const hubspot = await view.findByRole("button", {
    name: "Sign out of app-na2.hubspot.com",
  });
  fireEvent.click(hubspot);
  // Sign out asks first, and nothing is sent until it's confirmed.
  const asked = await view.findByRole("dialog");
  expect(writes).toHaveLength(0);
  fireEvent.click(within(asked).getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(row(view, HUBSPOT.site)).toBeNull());
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toEqual({ site: HUBSPOT.site });
  expect(writes[0].key).toBeTruthy();
  // The other site stays.
  expect(row(view, NOTION.site)).not.toBeNull();
  await view.findByText("Signed out of app-na2.hubspot.com");
});

test("a refused Sign out is said in the dialog that asked, then on its own row, and the site stays", async () => {
  const REFUSED = "This Bot's computer isn't answering. Try again in a moment.";
  serving([HUBSPOT, NOTION], { refuse: REFUSED });
  const view = open();
  fireEvent.click(
    await view.findByRole("button", {
      name: "Sign out of app-na2.hubspot.com",
    }),
  );
  const asked = await view.findByRole("dialog");
  fireEvent.click(within(asked).getByRole("button", { name: "Sign out" }));
  // Said in the dialog, where the person is looking, and the dialog stays open.
  const said = await within(asked).findByRole("alert");
  expect(said.textContent).toBe(REFUSED);
  expect(view.getByRole("dialog")).toBe(asked);
  expect(row(view, HUBSPOT.site)).not.toBeNull();
  // Once they cancel, it's said on the refused site's row, and on no other.
  fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const onRow = await within(row(view, HUBSPOT.site) as HTMLElement).findByRole(
    "alert",
  );
  expect(onRow.textContent).toBe(REFUSED);
  expect(
    within(row(view, NOTION.site) as HTMLElement).queryByRole("alert"),
  ).toBeNull();
  expect(row(view, HUBSPOT.site)).not.toBeNull();
  expect(writes).toHaveLength(1);
});

test("with no sites, it says how one gets here", async () => {
  serving([]);
  const view = open();
  await view.findByText("No sites yet");
  expect(
    view.getByText("When you sign this Bot in to a site, it shows here."),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: /Sign out/ })).toBeNull();
});

test("an OpenBot that doesn't list sign-ins shows no section and is never asked for one", async () => {
  serving([HUBSPOT], { offered: false });
  const view = open();
  await view.findByText("Computer");
  // The deployment answer has arrived and been read.
  await waitFor(() =>
    expect(
      queryClient.getQueryData(deploymentKeys.capabilities()),
    ).toBeDefined(),
  );
  await settleReactWork();
  expect(view.queryByText("Signed in")).toBeNull();
  expect(reads).toBe(0);
});
