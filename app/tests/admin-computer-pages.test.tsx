import {
  afterAll,
  afterEach,
  beforeAll,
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
  Outlet,
  RouterProvider,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { z } from "zod";
import {
  ComputerChangePage,
  ComputerPage,
  isComputerChange,
} from "@/components/manage/computer-pages";
import type { Computer } from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { Route as AdminComputersRoute } from "@/routes/_authed/admin/computers";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentBody,
  overviewResponse,
} from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin's Computers in the new design: each computer is a row that opens its own page, and every
 * change to it (Stop browser, Clear browser data, Reset, Update) is confirmed on a page of its own
 * that says what it really does. A computer in use shows its changes disabled, with why, and still
 * says an update is waiting; the server's refusal of one (409 COMPUTER_IN_USE) is said plainly with
 * the page kept as it was. On a server that doesn't
 * say whether a computer is in use (no `activity`), Clear browser data for a Bot isn't offered.
 *
 * Drawn under the real addresses, against a server stand-in at the API's paths that answers as the
 * API does and keeps every write it was sent.
 */

const ORGANIZATION = "/api/v2/organizations/default";
const COMPUTERS_PATH = `${ORGANIZATION}/computers`;

beforeAll(() => {
  GlobalRegistrator.register();
  setCurrentOrganization("default");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Sam's seat on Ada, a Bot, on Sam's computer. */
function seat(overrides: Partial<Computer> = {}): Computer {
  return {
    id: "person:sam|bot-ada",
    computer: "person:sam",
    kind: "person",
    personId: "sam",
    person: { name: "Sam Lee", email: "sam@acme.test" },
    botId: "bot-ada",
    running: true,
    startedAt: "2026-12-06T09:00:00.000Z",
    egress: null,
    activity: { state: "idle", since: null, conversation: null },
    ...overrides,
  };
}

type Write = { path: string; body: unknown };

function serve({
  computer = seat(),
  redesign = true,
  clearAnswer = () => Response.json({ cleared: true }),
}: {
  computer?: Computer;
  redesign?: boolean;
  clearAnswer?: () => Response;
} = {}) {
  const writes: Write[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.test");
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return Response.json({ ...deploymentBody({}), redesign });
    if (path === ME_PATH)
      return meResponse({
        user: { id: "ada-admin", name: "Ari", role: "admin" },
      });
    const overview = overviewResponse(path, {});
    if (overview) return overview;
    if (path === `${ORGANIZATION}/people/me/host-access`)
      return Response.json({
        connected: false,
        desktop: false,
        grants: [],
        pending: [],
      });
    if (path === `${ORGANIZATION}/bots`)
      return Response.json({
        bots: [{ id: "bot-ada", name: "Ada", avatarSeed: "ada" }],
        nextCursor: null,
      });
    if (init?.method === "POST" && path.startsWith(`${COMPUTERS_PATH}/`)) {
      writes.push({ path, body: JSON.parse(String(init.body)) });
      if (path === `${COMPUTERS_PATH}/clear-browser`) return clearAnswer();
      return Response.json({ wasRunning: true });
    }
    if (path === COMPUTERS_PATH)
      return Response.json({
        computers: [computer],
        isolation: "per-person",
        nextCursor: null,
      });
    return Response.json({ detail: "Not here." }, { status: 404 });
  }) as typeof fetch;
  return { writes };
}

const AdminComputers = AdminComputersRoute.options
  .component as () => ReactElement;

const bot = z.object({ bot: z.string().min(1).optional() });

function renderAt(path: string) {
  const root = createRootRoute({ component: Outlet });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/admin/computers",
    component: AdminComputers,
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/admin/computers/$computer",
    validateSearch: bot,
    component: function One() {
      const params = useParams({ strict: false });
      const search = useSearch({ strict: false });
      return <ComputerPage bot={search.bot} computer={params.computer ?? ""} />;
    },
  });
  const change = createRoute({
    getParentRoute: () => root,
    path: "/admin/computers/$computer/$change",
    validateSearch: bot,
    component: function Change() {
      const params = useParams({ strict: false });
      const search = useSearch({ strict: false });
      if (!isComputerChange(params.change)) return null;
      return (
        <ComputerChangePage
          bot={search.bot}
          change={params.change}
          computer={params.computer ?? ""}
        />
      );
    },
  });
  const audit = createRoute({
    getParentRoute: () => root,
    path: "/admin/audit",
    component: () => null,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([list, one, change, audit]),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

const PAGE = "/admin/computers/person:sam?bot=bot-ada";
const pathOf = (router: { state: { location: { pathname: string } } }) =>
  decodeURIComponent(router.state.location.pathname);

describe("Admin's Computers in the new design", () => {
  test("a row opens the computer's page; Reset is confirmed on a page, sends one reset, and comes back", async () => {
    const server = serve();
    const { view, router, user } = renderAt("/admin/computers");

    const row = (await view.findByText("Sam Lee · Ada")).closest("a");
    expect(row).toBeTruthy();
    // No buttons on the list's rows: every change starts on the computer's page.
    expect(view.queryByRole("button", { name: "Stop browser" })).toBeNull();
    await user.click(row as HTMLElement);
    await waitFor(() =>
      expect(pathOf(router)).toBe("/admin/computers/person:sam"),
    );

    await user.click(await view.findByRole("link", { name: /Reset computer/ }));
    await waitFor(() =>
      expect(pathOf(router)).toBe("/admin/computers/person:sam/reset"),
    );
    expect(await view.findByText(/You can't undo this\./)).toBeTruthy();
    // Nothing is sent before the change is confirmed.
    expect(server.writes).toEqual([]);

    await user.click(view.getByRole("button", { name: "Reset computer" }));
    await waitFor(() =>
      expect(pathOf(router)).toBe("/admin/computers/person:sam"),
    );
    expect(server.writes).toEqual([
      {
        path: `${COMPUTERS_PATH}/reset`,
        body: { computer: "person:sam", botId: "bot-ada" },
      },
    ]);
  });

  test("Cancel on a confirm page sends nothing and goes back to the computer", async () => {
    const server = serve();
    const { view, router, user } = renderAt(
      "/admin/computers/person:sam/stop?bot=bot-ada",
    );
    await view.findByRole("button", { name: "Stop browser" });
    // A link drawn as a button: Base UI gives it the button role.
    await user.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(pathOf(router)).toBe("/admin/computers/person:sam"),
    );
    expect(server.writes).toEqual([]);
  });

  test("an admin clears a Bot's browser with clearComputerBrowser, after confirming", async () => {
    const server = serve();
    const { view, router, user } = renderAt(PAGE);
    await user.click(
      await view.findByRole("link", { name: /Clear browser data/ }),
    );
    await user.click(
      await view.findByRole("button", { name: "Clear browser data" }),
    );
    await waitFor(() =>
      expect(pathOf(router)).toBe("/admin/computers/person:sam"),
    );
    expect(server.writes).toEqual([
      {
        path: `${COMPUTERS_PATH}/clear-browser`,
        body: { computer: "person:sam", botId: "bot-ada" },
      },
    ]);
  });

  test("the server refusing a computer in use is said plainly, and the page stays as it was", async () => {
    const server = serve({
      clearAnswer: () =>
        Response.json(
          {
            code: "COMPUTER_IN_USE",
            detail: "Finish the current session before changing this computer.",
          },
          { status: 409 },
        ),
    });
    const { view, router, user } = renderAt(
      "/admin/computers/person:sam/clear?bot=bot-ada",
    );
    await user.click(
      await view.findByRole("button", { name: "Clear browser data" }),
    );
    const refusal = await view.findByRole("alert");
    expect(refusal.textContent).toBe(
      "Finish the current session before changing this computer.",
    );
    expect(pathOf(router)).toBe("/admin/computers/person:sam/clear");
    expect(server.writes.length).toBe(1);
  });

  /** Sam's seat while a Bot works on it, with a newer computer image waiting. */
  const busyWithUpdate = () =>
    seat({
      updateAvailable: true,
      activity: {
        state: "working",
        since: "2026-12-06T10:00:00.000Z",
        conversation: { id: "conv-1", threadId: "t-1", title: "Q4 report" },
      },
    });

  test("a computer in use still says an update is waiting, in the list and on its page", async () => {
    serve({ computer: busyWithUpdate() });
    const { view, user } = renderAt("/admin/computers");
    // The list's row names the waiting update beside "In use".
    const row = await view.findByRole("link", {
      name: /Sam Lee · Ada.*In use.*Update available/,
    });
    await user.click(row);

    const conversation = await view.findByRole("link", {
      name: /Current conversation/,
    });
    expect(conversation.getAttribute("href")).toBe("/channel/conv-1");
    // Every change the computer has is still shown, held until the session finishes, and each
    // row points at the one line that says why.
    const why = view
      .getAllByRole("status")
      .find(
        (one) =>
          one.textContent ===
          "Finish the current session before changing this computer.",
      );
    expect(why).toBeTruthy();
    for (const name of [
      /Stop browser/,
      /Clear browser data/,
      /Reset computer/,
      /Update computer/,
    ]) {
      expect(view.queryByRole("link", { name })).toBeNull();
      const change = view.getByRole("button", { name });
      expect((change as HTMLButtonElement).disabled).toBe(true);
      expect(change.getAttribute("aria-describedby")).toBe(why?.id ?? "");
    }
  });

  test("the update's confirm page for a computer in use says it must wait, and offers nothing to press", async () => {
    const server = serve({ computer: busyWithUpdate() });
    const { view } = renderAt("/admin/computers/person:sam/update?bot=bot-ada");
    const refusal = await view.findByRole("alert");
    expect(refusal.textContent).toBe(
      "Finish the current session before changing this computer.",
    );
    expect(view.queryByRole("button", { name: "Update computer" })).toBeNull();
    expect(view.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(server.writes).toEqual([]);
  });

  test("on a server that doesn't say whether a computer is in use, a Bot's browser can't be cleared", async () => {
    const { activity: _none, ...older } = seat();
    serve({ computer: older });
    const { view } = renderAt(PAGE);
    expect(
      await view.findByRole("link", { name: /Reset computer/ }),
    ).toBeTruthy();
    expect(view.queryByRole("link", { name: /Clear browser data/ })).toBeNull();
    // And the address of its confirm page offers nothing to press.
    cleanup();
    const again = renderAt("/admin/computers/person:sam/clear?bot=bot-ada");
    await again.view.findByText("This computer is no longer available.");
    expect(
      again.view.queryByRole("button", { name: "Clear browser data" }),
    ).toBeNull();
  });

  test("with the new design off, the list keeps today's buttons on each row", async () => {
    serve({ redesign: false });
    const { view } = renderAt("/admin/computers");
    const title = await view.findByText("Sam Lee · Ada");
    const row = title.closest("[data-slot=item]") as HTMLElement;
    expect(
      within(row).getByRole("button", { name: "Stop browser" }),
    ).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Reset" })).toBeTruthy();
  });
});
