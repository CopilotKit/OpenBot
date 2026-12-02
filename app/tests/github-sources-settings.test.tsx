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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AddGithubRepositoryPage,
  GithubSources,
} from "@/components/settings/github-sources";
import { GITHUB_EVENT_SOURCES_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * GitHub's page under Apps: the repositories whose events can start a responsibility, and the
 * screen of its own a repository is added on.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const writes: { request: string; body: unknown }[] = [];
function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({
        request: `${method} ${String(input)}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({
        githubEventSource: {
          id: "g2",
          source: "github",
          repository: "acme/web",
          createdAt: "2026-10-09T10:00:00Z",
          webhookPath: "/api/events/github/g2",
        },
      });
    }
    // Anywhere but the API's GitHub event sources, nothing is connected.
    if (pathOf(input) !== GITHUB_EVENT_SOURCES_PATH)
      return Response.json({ error: "not served" }, { status: 404 });
    return Response.json({
      nextCursor: null,
      githubEventSources: [
        {
          id: "g1",
          source: "github",
          repository: "acme/app",
          createdAt: "2026-10-09T10:00:00Z",
          // The server's own address for it, which the screen shows rather than builds from the id.
          webhookPath: "/api/events/github/hook-g1",
        },
      ],
    });
  }) as unknown as typeof fetch;
}

/** GitHub's page and its Add a repository screen, at their addresses, opened on `start`. */
function draw(start = "/connections/github") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const githubPage = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: GithubSources,
  });
  const addPage = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key/repositories/new",
    component: AddGithubRepositoryPage,
  });
  const history = createMemoryHistory({ initialEntries: [start] });
  const router = createRouter({
    routeTree: root.addChildren([githubPage, addPage]),
    history,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { history });
}

test("a connected repository copies the webhook address the server answers, to paste into GitHub", async () => {
  serving();
  const copied: string[] = [];
  const clipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  try {
    const view = draw();
    expect(await view.findByText("acme/app")).toBeTruthy();
    // The raw address isn't drawn on the row: one press copies it.
    expect(
      view.queryByText(`${window.location.origin}/api/events/github/hook-g1`),
    ).toBeNull();
    fireEvent.click(
      view.getByRole("button", { name: "Copy webhook address for acme/app" }),
    );
    await waitFor(() =>
      expect(copied).toEqual([
        `${window.location.origin}/api/events/github/hook-g1`,
      ]),
    );
    // Said on the button, and to a screen reader: the button's name is its words once copied.
    expect(await view.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(
      view.container.querySelector("[aria-live=polite]")?.textContent,
    ).toBe("Copied");
    // The row is removed with Remove; Disconnect is the account's.
    expect(view.getByRole("button", { name: "Remove acme/app" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Disconnect" })).toBeNull();
    // The steps are behind How to set up.
    expect(view.getByRole("button", { name: "How to set up" })).toBeTruthy();
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  }
});

test("a webhook address that can't be copied is shown, to copy by hand", async () => {
  serving();
  const clipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });
  try {
    const view = draw();
    await view.findByText("acme/app");
    fireEvent.click(
      view.getByRole("button", { name: "Copy webhook address for acme/app" }),
    );
    // It says the copy failed, and shows the address on a line of its own, to select.
    expect((await view.findByRole("alert")).textContent).toBe(
      "Couldn't copy. Select the address and copy it yourself.",
    );
    const address = view.getByText(
      `${window.location.origin}/api/events/github/hook-g1`,
    );
    expect(address.closest("[data-slot=item-footer]")).toBeTruthy();
    expect(address.className).toContain("select-all");
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  }
});

test("Add a repository opens a screen of its own, which sends the repository with its secret and goes back", async () => {
  serving();
  const view = draw();
  const user = userEvent.setup({ document });
  await view.findByText("acme/app");
  await user.click(view.getByRole("button", { name: "Add a repository" }));
  await waitFor(() =>
    expect(view.history.location.pathname).toBe(
      "/connections/github/repositories/new",
    ),
  );
  // A screen, not a dialog: a heading of its own and a way back to GitHub's page.
  expect(view.queryByRole("dialog")).toBeNull();
  expect(
    await view.findByRole("heading", { name: "Add a repository" }),
  ).toBeTruthy();
  expect(
    view.getByRole("button", { name: "GitHub" }).getAttribute("href"),
  ).toBe("/connections/github");
  await user.type(
    view.getByRole("textbox", { name: "Repository" }),
    "acme/web",
  );
  await user.type(view.getByLabelText("Webhook secret"), "s3cret");
  fireEvent.click(view.getByRole("button", { name: "Connect events" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `POST ${GITHUB_EVENT_SOURCES_PATH}`,
      body: { repository: "acme/web", secret: "s3cret" },
    }),
  );
  // Added, it goes back to GitHub's page and its list.
  await waitFor(() =>
    expect(view.history.location.pathname).toBe("/connections/github"),
  );
  expect(await view.findByText("acme/app")).toBeTruthy();
});

test("Cancel on Add a repository goes back to GitHub's page without sending anything", async () => {
  serving();
  const view = draw("/connections/github/repositories/new");
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(view.history.location.pathname).toBe("/connections/github"),
  );
  expect(writes).toEqual([]);
});
