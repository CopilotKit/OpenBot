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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { Route as AdminComputersRoute } from "@/routes/_authed/admin/computers";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentResponse,
  overviewResponse,
} from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin's Computers on an organization with more computers than a page: the first page shows at
 * once, Show more reads the next while the server says there is one, and the search asks the server,
 * so a computer far past the first page is found. Stopping a computer on a later page re-reads the
 * pages already shown, and the row is still there.
 *
 * Drawn for real: the page with its own queries and the generated client, against a server stand-in
 * at the API's addresses that pages the list as the API does (50 a page by default, a cursor bound to
 * its search, nextCursor null at the end) and keeps every request it was sent.
 */

const ORGANIZATION = "/api/v2/organizations/default";
const COMPUTERS_PATH = `${ORGANIZATION}/computers`;
const HOST_ACCESS_PATH = `${ORGANIZATION}/people/me/host-access`;
const BOTS_PATH = `${ORGANIZATION}/bots`;

/** 130 people's computers, in the list's own order; the 121st is Zelda's, on the third page. */
const FLEET = Array.from({ length: 130 }, (_, index) => {
  const id = `person-${String(index).padStart(3, "0")}`;
  return {
    id: `person:${id}`,
    computer: `person:${id}`,
    kind: "person" as const,
    personId: id,
    person:
      index === 120
        ? { name: "Zelda Quartermain", email: "zelda@acme.test" }
        : {
            name: `Person ${String(index).padStart(3, "0")}`,
            email: `${id}@acme.test`,
          },
    running: true,
    startedAt: "2026-12-06T09:00:00.000Z",
    egress: null,
  };
});

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function serve() {
  /** Every request for the list, as `?<query>`. */
  const listed: string[] = [];
  const stopped: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.test");
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH) return deploymentResponse({});
    if (path === ME_PATH)
      return meResponse({ user: { id: "ada", name: "Ada", role: "admin" } });
    const overview = overviewResponse(path, {});
    if (overview) return overview;
    if (path === `${ORGANIZATION}/teams`)
      return Response.json({ teams: [], canCreate: true, nextCursor: null });
    if (path === `${ORGANIZATION}/settings/windows-allowlist`)
      return Response.json({ enabled: false, apps: [], available: false });
    if (path === HOST_ACCESS_PATH)
      return Response.json({
        connected: false,
        desktop: false,
        grants: [],
        pending: [],
      });
    if (path === BOTS_PATH)
      return Response.json({ bots: [], nextCursor: null });
    if (path === `${COMPUTERS_PATH}/stop` && init?.method === "POST") {
      stopped.push(JSON.parse(String(init.body)));
      return Response.json({ wasRunning: true });
    }
    if (path === COMPUTERS_PATH) {
      listed.push(url.search);
      const search = url.searchParams.get("search")?.trim().toLowerCase() ?? "";
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const matching = FLEET.filter(
        (one) =>
          !search ||
          one.computer.includes(search) ||
          one.person.name.toLowerCase().includes(search) ||
          one.person.email.includes(search),
      );
      const cursor = url.searchParams.get("cursor");
      const from = cursor
        ? (JSON.parse(atob(cursor)) as { after: number; search: string })
        : { after: 0, search };
      // A cursor is read only with the search it was given with, as the API does.
      if (from.search !== search)
        return Response.json(
          { detail: "That cursor belongs to a different list." },
          { status: 400 },
        );
      const page = matching.slice(from.after, from.after + limit);
      const next = from.after + limit;
      return Response.json({
        computers: page,
        isolation: "per-person",
        nextCursor:
          next < matching.length
            ? btoa(JSON.stringify({ after: next, search }))
            : null,
      });
    }
    return Response.json({ detail: "Not here." }, { status: 404 });
  }) as typeof fetch;
  return { listed, stopped };
}

function draw(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => ui }),
  });
  return {
    view: render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
    user: userEvent.setup({ document }),
  };
}

const AdminComputers = AdminComputersRoute.options
  .component as () => ReactElement;

/** The computers' rows, by the name each is shown as. */
const rows = (view: ReturnType<typeof render>) =>
  view.getAllByRole("button", { name: /Stop browser|Working…/ }).length;

describe("Admin's Computers, a page at a time", () => {
  test("shows the first page, and Show more reads the next until the server says there are no more", async () => {
    const server = serve();
    const { view, user } = draw(<AdminComputers />);

    expect(await view.findByText("Person 000's computer")).toBeTruthy();
    expect(rows(view)).toBe(50);
    expect(view.queryByText("Zelda Quartermain's computer")).toBeNull();
    expect(server.listed).toEqual([""]);

    await user.click(view.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(rows(view)).toBe(100));
    await user.click(view.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(rows(view)).toBe(130));
    expect(view.getByText("Zelda Quartermain's computer")).toBeTruthy();
    // The last page: nothing more to show.
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(server.listed.length).toBe(3);
  });

  test("the search asks the server, so a computer far past the first page is found", async () => {
    const server = serve();
    const { view, user } = draw(<AdminComputers />);

    const box = await view.findByRole("searchbox", {
      name: "Search computers",
    });
    await user.type(box, "zelda");
    expect(await view.findByText("Zelda Quartermain's computer")).toBeTruthy();
    await waitFor(() => expect(rows(view)).toBe(1));
    expect(server.listed.at(-1)).toBe("?search=zelda");
    // One request for the typing, not one per key.
    expect(server.listed.filter((query) => query.includes("search"))).toEqual([
      "?search=zelda",
    ]);
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("a search that finds nothing says so, and clearing it shows them all again", async () => {
    serve();
    const { view, user } = draw(<AdminComputers />);

    const box = await view.findByRole("searchbox", {
      name: "Search computers",
    });
    await user.type(box, "nobody");
    expect(await view.findByText("No matches")).toBeTruthy();
    expect(
      view.getByText(
        'No computer matches "nobody". Clear the search to see them all.',
      ),
    ).toBeTruthy();
    // The search box stays, so the search can be changed.
    await user.type(box, "{Backspace}".repeat("nobody".length));
    expect((box as HTMLInputElement).value).toBe("");
    await waitFor(() => expect(rows(view)).toBe(50));
    expect(view.queryByText("No matches")).toBeNull();
  });

  test("an organization with no computers says none have started, with no search box", async () => {
    serve();
    globalThis.fetch = ((original) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://openbot.test");
        if (url.pathname === COMPUTERS_PATH)
          return Response.json({
            computers: [],
            isolation: "per-person",
            nextCursor: null,
          });
        return original(input, init);
      }) as typeof fetch)(globalThis.fetch);
    const { view } = draw(<AdminComputers />);

    expect(await view.findByText("No computers yet")).toBeTruthy();
    expect(
      view.queryByRole("searchbox", { name: "Search computers" }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("stopping a computer on the second page stops that one, and the pages already shown are read again", async () => {
    const server = serve();
    const { view, user } = draw(<AdminComputers />);

    await view.findByText("Person 000's computer");
    await user.click(view.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(rows(view)).toBe(100));
    const before = server.listed.length;

    // The row: the words, and beside them its buttons.
    const row = view
      .getByText("Person 075's computer")
      .closest("[data-slot=item-content]")?.parentElement;
    const stop = row?.querySelector("button");
    expect(stop?.textContent).toBe("Stop browser");
    await act(async () => {
      stop?.click();
    });
    await waitFor(() =>
      expect(server.stopped).toEqual([{ computer: "person:person-075" }]),
    );
    // Both pages read again, from the first, so the list after a stop is the server's.
    await waitFor(() =>
      expect(server.listed.slice(before)).toEqual([
        "",
        `?cursor=${btoa(JSON.stringify({ after: 50, search: "" }))}`,
      ]),
    );
    expect(rows(view)).toBe(100);
    expect(view.getByText("Person 075's computer")).toBeTruthy();
  });
});
