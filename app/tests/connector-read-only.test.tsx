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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { setupServer } from "msw/node";
import { AppToolRows } from "@/components/manage/app-tool-rows";
import { PluginPage } from "@/components/manage/plugin-page";
import { ReadOnlyReviewPage } from "@/components/manage/read-only-review-page";
import { Toaster, toast } from "@/components/ui/toast";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { deploymentKeys } from "@/lib/deployment/queries";
import { toolName } from "@/lib/plugins/tool-words";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";
import { connectorPageAnswer } from "./connector-read-only-page";
import {
  googleCalendar,
  type ToolPermissionsServer,
} from "./tool-permissions-api";

/**
 * Read only for a connector, through the screens an admin uses: Action permissions on the connector's
 * page, the review on its own page, one save, and the connector's page again with every action that
 * may change something blocked by Read only. And what a member's own list says about those actions.
 *
 * The server is MSW, answering review and apply as the contract says (tool-permissions-api.ts checks
 * every body and answer against the generated schema) and everything else the page reads through the
 * areas' own helpers. Google Calendar is the reported one: 50 actions, 22 reads, 2 changes already
 * blocked, so turning read-only on blocks 26 more.
 */

let state: ToolPermissionsServer;
let role: "admin" | "member" = "admin";

const server = setupServer();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  state = googleCalendar();
  role = "admin";
  server.use(
    http.all("*", ({ request }) => connectorPageAnswer(state, request, role)),
  );
});
afterEach(() => {
  toast.close();
  cleanup();
  server.resetHandlers();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const APP = "googlecalendar";

/** The connector's key, from whichever of the two addresses is open. */
function useKeyParam(): string {
  return (useParams({ strict: false }) as { key: string }).key;
}

/** The connector's page and its review page, at their addresses, in the app's own cache. */
function draw(at: string) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Toaster />
      </>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key",
    component: function Page() {
      return <PluginPage pluginKey={useKeyParam()} />;
    },
  });
  const review = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key/read-only",
    component: function Review() {
      return <ReadOnlyReviewPage pluginKey={useKeyParam()} />;
    },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([page, review]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotListScopeProvider scope="caller">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
  return { view, router };
}

const reviews = () => state.sent.filter((one) => one.op === "review");
const applies = () => state.sent.filter((one) => one.op === "apply");

describe("Read only for a connector, from its admin page", () => {
  test("an admin reviews 26 more blocks, saves once, and the page shows Read only on with every change blocked by it", async () => {
    const { view, router } = draw(`/admin/plugins/${APP}`);
    const user = userEvent.setup({ document });

    // Action permissions, above the actions: off, with the review to turn it on. It goes to the
    // review's own screen, so it is a link, not a button (announced as one, it said it acts here).
    const open = await view.findByRole("link", {
      name: "Review read-only setting",
    });
    expect(open.getAttribute("href")).toBe(`/admin/plugins/${APP}/read-only`);
    expect(
      view.container
        .querySelector("[data-read-only]")
        ?.getAttribute("data-read-only"),
    ).toBe("off");
    await user.click(open);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/admin/plugins/${APP}/read-only`,
      ),
    );

    // The review: asked once for read-only on, and nothing saved by asking.
    const changes = await view.findByRole("button", {
      name: "Review 26 changes",
    });
    expect(reviews().map((one) => one.body)).toEqual([{ readOnly: true }]);
    expect(applies()).toEqual([]);
    // Closed at first; opened in place, every action that gets stricter and none that loosens.
    expect(changes.getAttribute("aria-expanded")).toBe("false");
    await user.click(changes);
    expect(changes.getAttribute("aria-expanded")).toBe("true");
    const stricter = await view.findByRole("region", { name: "Stricter" });
    expect(stricter.querySelectorAll("[data-review-row]").length).toBe(26);
    expect(view.queryByRole("region", { name: "Less strict" })).toBeNull();
    // A read is never among them, nor an action already blocked.
    expect(
      stricter.querySelector('[data-review-row="GOOGLECALENDAR_LIST_01"]'),
    ).toBeNull();
    expect(
      stricter.querySelector('[data-review-row="GOOGLECALENDAR_CHANGE_01"]'),
    ).toBeNull();

    // One save, however fast the press is repeated, with the review's token and a key.
    const turnOn = view.getByRole("button", { name: "Turn on read-only" });
    await user.dblClick(turnOn);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/admin/plugins/${APP}`),
    );
    expect(applies().length).toBe(1);
    const saved = applies()[0];
    const token = (saved?.body as { reviewToken?: string } | undefined)
      ?.reviewToken;
    expect(saved?.body).toEqual({ readOnly: true, reviewToken: token });
    expect(String(token).startsWith("review:")).toBe(true);
    expect(saved?.key).toBeTruthy();
    expect(state.app.organizationReadOnly).toBe(true);

    // The result is said, once, as a confirmation wherever the person is.
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-slot=toast][data-type="success"]')
          .length,
      ).toBe(1),
    );

    // Back on the connector: on, with the review to turn it off, and 28 actions blocked by it.
    await view.findByRole("link", { name: "Review turning off read-only" });
    expect(
      view.container
        .querySelector("[data-read-only]")
        ?.getAttribute("data-read-only"),
    ).toBe("on");
    await waitFor(() =>
      expect(
        view.container.querySelectorAll("[data-blocked-by-read-only]").length,
      ).toBe(28),
    );
    // What each action was set to is kept: the two blocked ones still say Blocked for everybody.
    const kept = view.getByRole("combobox", {
      name: `${toolName(APP, "GOOGLECALENDAR_CHANGE_01")}: permission for everybody`,
    });
    expect(kept.textContent).toContain("Blocked");
    const send = view.getByRole("combobox", {
      name: `${toolName(APP, "GOOGLECALENDAR_CHANGE_10")}: permission for everybody`,
    });
    expect(send.textContent).toContain("Members choose");
  });

  test("Back leaves the review without saving anything", async () => {
    const { view, router } = draw(`/admin/plugins/${APP}/read-only`);
    const user = userEvent.setup({ document });
    await view.findByRole("button", { name: "Turn on read-only" });
    // A link back to the connector, not a button.
    const back = view.getByRole("link", { name: "Back" });
    expect(back.getAttribute("href")).toBe(`/admin/plugins/${APP}`);
    await user.click(back);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/admin/plugins/${APP}`),
    );
    expect(applies()).toEqual([]);
    expect(state.app.organizationReadOnly).toBe(false);
  });

  test("when something changed since the review, nothing is saved, the review is read again and the person is told", async () => {
    const { view } = draw(`/admin/plugins/${APP}/read-only`);
    const user = userEvent.setup({ document });
    await view.findByRole("button", { name: "Review 26 changes" });

    // Another admin blocks one more action after this review was worked out.
    state.levels.GOOGLECALENDAR_CHANGE_03 = "blocked";
    await user.click(view.getByRole("button", { name: "Turn on read-only" }));

    const alert = await view.findByRole("alert");
    expect(alert.getAttribute("data-refusal")).toBe("outdated");
    expect(state.app.organizationReadOnly).toBe(false);
    expect(state.operations).toBe(0);
    // Read again, so what is on screen is what saving would do now.
    await view.findByRole("button", { name: "Review 25 changes" });
    expect(reviews().length).toBe(2);

    // Pressing again saves the new review, with a new key.
    await user.click(view.getByRole("button", { name: "Turn on read-only" }));
    await waitFor(() => expect(state.app.organizationReadOnly).toBe(true));
    const [first, second] = applies();
    expect(second?.key).not.toBe(first?.key);
  });

  test("a catalog the server couldn't read is said with Retry, never as a connector with nothing to change", async () => {
    state.catalogUnavailable = 1;
    const { view } = draw(`/admin/plugins/${APP}/read-only`);
    const user = userEvent.setup({ document });

    const alert = await view.findByRole("alert");
    const retry = within(alert).getByRole("button", { name: "Retry" });
    expect(
      view.queryByRole("button", { name: "Turn on read-only" }),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: /^Review \d+ changes?$/ }),
    ).toBeNull();

    await user.click(retry);
    await view.findByRole("button", { name: "Review 26 changes" });
    expect(
      view.getByRole("button", { name: "Turn on read-only" }),
    ).toBeTruthy();
    expect(applies()).toEqual([]);
  });

  test("turning read-only off reviews the other way and saves it", async () => {
    state.app.organizationReadOnly = true;
    const { view, router } = draw(`/admin/plugins/${APP}`);
    const user = userEvent.setup({ document });
    await user.click(
      await view.findByRole("link", { name: "Review turning off read-only" }),
    );
    await view.findByRole("button", { name: "Review 26 changes" });
    expect(reviews().map((one) => one.body)).toEqual([{ readOnly: false }]);
    // Every one of them gets less strict; the two blocked by their own setting stay blocked.
    expect(view.queryByRole("region", { name: "Stricter" })).toBeNull();
    await user.click(view.getByRole("button", { name: "Turn off read-only" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/admin/plugins/${APP}`),
    );
    expect(state.app.organizationReadOnly).toBe(false);
    expect(state.levels.GOOGLECALENDAR_CHANGE_01).toBe("blocked");
    await view.findByRole("link", { name: "Review read-only setting" });
  });
});

describe("a member's own list of a read-only connector's actions", () => {
  test("an action blocked by Read only is set by their admin, locked, and says why", async () => {
    state.app.organizationReadOnly = true;
    role = "member";
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
    });
    const root = createRootRoute({
      component: () => (
        <AppToolRows
          appId={APP}
          appName="Google Calendar"
          levelsFor="me"
          listed={[]}
          personal={false}
        />
      ),
    });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      routeTree: root,
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const change = toolName(APP, "GOOGLECALENDAR_CHANGE_10");
    const read = toolName(APP, "GOOGLECALENDAR_LIST_01");
    const changeLevel = await view.findByRole("combobox", {
      name: `${change}: permission`,
    });
    await waitFor(() => expect(changeLevel.textContent).toContain("Blocked"));
    expect(changeLevel.hasAttribute("disabled")).toBe(true);
    const row = changeLevel.closest("[data-slot=item]") as HTMLElement;
    expect(row.querySelector("[data-blocked-by-read-only]")).toBeTruthy();
    // A read stays theirs to set.
    const readLevel = view.getByRole("combobox", {
      name: `${read}: permission`,
    });
    expect(readLevel.hasAttribute("disabled")).toBe(false);

    // Why, in the action's details.
    const user = userEvent.setup({ document });
    await user.click(view.getByRole("button", { name: `About ${change}` }));
    const dialog = await view.findByRole("dialog", { name: change });
    expect(dialog.textContent).toContain("read-only for everyone's Bots");
  });
});
