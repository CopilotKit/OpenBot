import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { BotAdminSidebar } from "@/components/bot-admin/bot-admin-sidebar";
import { BotAdminHome } from "@/components/bot-admin/home";
import { BotAdminFrame } from "@/components/bot-admin/layout";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { personBody } from "./accounts-api";
import {
  type BotSeed,
  botFoldersServer,
  type FolderSeed,
} from "./bot-folders-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot admin's sidebar, drawn from the server's answers through the generated client: the folders,
 * where each Bot sits and the Bots the person can use become the Org library, My bots and Shared with
 * me. The server is `botFoldersServer`, which keeps the spec's rules (bot-admin-folders.yaml) and
 * pages every list two to a page, so a screen that reads only the first page shows less than it
 * should and fails here.
 */

const server = setupServer(
  // Anything else the page asks for is not this test's business.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(async () => {
  cleanup();
  server.resetHandlers();
  queryClient.clear();
  await settleReactWork();
});
afterAll(async () => {
  server.close();
  setCurrentOrganization(undefined);
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const FOLDERS: FolderSeed[] = [
  { id: "bfd_company", space: "library", name: "Company" },
  { id: "bfd_sales", space: "library", parentId: "bfd_company", name: "Sales" },
  { id: "bfd_side", space: "mine", name: "Side projects" },
];

const BOTS: BotSeed[] = [
  {
    id: "bot_sales",
    name: "Sales Helper",
    mine: false,
    place: { space: "library", folderId: "bfd_sales" },
  },
  {
    id: "bot_handbook",
    name: "Handbook",
    mine: false,
    place: { space: "library", folderId: null },
  },
  {
    id: "bot_draft",
    name: "Draft Writer",
    mine: true,
    place: { space: "mine", folderId: "bfd_side" },
  },
  // The person's own, placed nowhere: the top of My bots.
  { id: "bot_notes", name: "Notes Bot", mine: true },
  // Somebody else's, not in the library: Shared with me.
  { id: "bot_team", name: "Teammate Bot", mine: false },
];

function draw(onNewBot: (botId: string) => void = () => {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <BotAdminSidebar
        onHome={() => {}}
        onNewBot={onNewBot}
        onPickBot={() => {}}
      />
    </QueryClientProvider>,
  );
}

const ADD = (name: string) => `Add a bot or folder in ${name}`;

test("the tree is built from the folders, where each Bot sits and the Bots the person can use, and a member gets no + on the Org library", async () => {
  const fake = botFoldersServer({
    botAdmin: true,
    admin: false,
    folders: FOLDERS,
    bots: BOTS,
  });
  server.use(...fake.handlers);
  const view = draw();

  const library = await view.findByRole("region", { name: "Org library" });
  // Nested and open: Sales inside Company, its Bot inside Sales, and the count from the server.
  const company = within(library).getByRole("button", {
    name: /^Company, 1 Bot$/,
  });
  expect(company.getAttribute("aria-expanded")).toBe("true");
  const sales = within(library).getByRole("button", { name: /^Sales, 1 Bot$/ });
  expect(
    within(company.closest("li") as HTMLElement).getByRole("button", {
      name: /^Sales, /,
    }),
  ).toBe(sales);
  expect(
    within(sales.closest("li") as HTMLElement).getByRole("button", {
      name: "Sales Helper",
    }),
  ).toBeTruthy();
  expect(
    within(library).getByRole("button", { name: "Handbook" }),
  ).toBeTruthy();
  // A member adds nothing to the Org library: no + on it or on any of its folders.
  for (const name of ["Org library", "Company", "Sales"])
    expect(view.queryByRole("button", { name: ADD(name) })).toBeNull();

  const mine = view.getByRole("region", { name: "My bots" });
  const side = within(mine).getByRole("button", {
    name: /^Side projects, 1 Bot$/,
  });
  expect(
    within(side.closest("li") as HTMLElement).getByRole("button", {
      name: "Draft Writer",
    }),
  ).toBeTruthy();
  expect(within(mine).getByRole("button", { name: "Notes Bot" })).toBeTruthy();
  for (const name of ["My bots", "Side projects"])
    expect(
      view
        .getByRole("button", { name: ADD(name) })
        .getAttribute("aria-haspopup"),
    ).toBe("menu");

  // Only the Bot that is neither theirs nor in the library.
  const shared = view.getByRole("region", { name: "Shared with me" });
  expect(
    within(shared)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Teammate Bot"]);

  // Every page of each list was read, two to a page.
  const paths = fake.requests.map((request) => request.path);
  expect(paths).toContain(
    "/api/v2/organizations/default/bot-folders?limit=100&cursor=2",
  );
  expect(paths).toContain(
    "/api/v2/organizations/default/bot-places?limit=100&cursor=2",
  );
});

test("New bot here makes a Bot, puts it in that folder, and hands it over", async () => {
  const fake = botFoldersServer({
    botAdmin: true,
    admin: false,
    folders: FOLDERS,
    bots: BOTS,
  });
  server.use(...fake.handlers);
  const opened: string[] = [];
  const view = draw((botId) => opened.push(botId));
  const user = userEvent.setup({ document });

  await user.click(
    await view.findByRole("button", { name: ADD("Side projects") }),
  );
  const menu = await view.findByRole("menu");
  await user.click(
    within(menu).getByRole("menuitem", { name: "New bot here" }),
  );

  await waitFor(() => expect(opened).toEqual(["bot_new_1"]));
  const writes = fake.requests.filter((request) => request.method !== "GET");
  expect(writes.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST /api/v2/organizations/default/bots",
    "PUT /api/v2/organizations/default/bot-places/bot_new_1",
  ]);
  expect(writes[0]?.body).toMatchObject({
    name: "Untitled bot",
    visibility: "private",
  });
  // No model: it follows the default.
  expect(writes[0]?.body).not.toHaveProperty("defaultModel");
  expect(writes[1]?.body).toEqual({ space: "mine", folderId: "bfd_side" });
  for (const write of writes) expect(write.key).toMatch(/^[0-9a-f]{32}$/);

  const side = view.getByRole("button", { name: /^Side projects, / });
  expect(
    await within(side.closest("li") as HTMLElement).findByRole("button", {
      name: "Untitled bot",
    }),
  ).toBeTruthy();
});

test("a Bot made with New bot here opens on its Sharing tab, private until shared", async () => {
  const fake = botFoldersServer({
    botAdmin: true,
    admin: true,
    folders: FOLDERS,
    bots: BOTS,
  });
  server.use(
    ...fake.handlers,
    http.get("*/api/v2/organizations/default/people/me", () =>
      HttpResponse.json({
        person: personBody({
          id: "u-admin",
          name: "Dana",
          email: "dana@example.com",
          role: "admin",
        }),
      }),
    ),
  );
  // Bot admin's own frame, in a router with the pages it can open.
  const root = createRootRoute({ component: Outlet });
  const frame = createRoute({
    getParentRoute: () => root,
    path: "/bot-admin",
    component: BotAdminFrame,
  });
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => frame,
      path,
      component: path === "/" ? BotAdminHome : () => <p>page</p>,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/bot-admin"] }),
    routeTree: root.addChildren([
      frame.addChildren([page("/"), page("$botId"), page("$botId/sharing")]),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });

  await view.findByRole("heading", { name: "Folders" });
  await user.click(
    await view.findByRole("button", { name: ADD("Org library") }),
  );
  await user.click(
    within(await view.findByRole("menu")).getByRole("menuitem", {
      name: "New bot here",
    }),
  );

  // On its Sharing tab: choosing who can use it is the next step (Glean, ChatGPT's workspace agents).
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bot-admin/bot_new_1/sharing"),
  );
  // Made private, wherever it was put: the Org library folder gives nobody access.
  const made = fake.requests.find(
    (request) =>
      request.method === "POST" &&
      request.path === "/api/v2/organizations/default/bots",
  );
  expect(made?.body).toMatchObject({ visibility: "private" });
});

test("an admin's New folder here in the Org library makes the folder and names it in place", async () => {
  const fake = botFoldersServer({
    botAdmin: true,
    admin: true,
    folders: FOLDERS,
    bots: BOTS,
  });
  server.use(...fake.handlers);
  const view = draw();
  const user = userEvent.setup({ document });

  await user.click(
    await view.findByRole("button", { name: ADD("Org library") }),
  );
  const menu = await view.findByRole("menu");
  await user.click(
    within(menu).getByRole("menuitem", { name: "New folder here" }),
  );

  const field = await view.findByRole("textbox", { name: "Folder name" });
  await user.clear(field);
  await user.type(field, "Handbooks{Enter}");

  const library = view.getByRole("region", { name: "Org library" });
  expect(
    await within(library).findByRole("button", { name: /^Handbooks, 0 Bots$/ }),
  ).toBeTruthy();
  const writes = fake.requests.filter((request) => request.method !== "GET");
  expect(
    writes.map((request) => [request.method, request.path, request.body]),
  ).toEqual([
    [
      "POST",
      "/api/v2/organizations/default/bot-folders",
      { name: "New folder", space: "library" },
    ],
    [
      "PATCH",
      "/api/v2/organizations/default/bot-folders/bfd_new_1",
      { name: "Handbooks" },
    ],
  ]);
});

test.each(["Enter", "Escape"])(
  "an input method's %s does not end a folder's rename",
  async (key) => {
    const fake = botFoldersServer({
      botAdmin: true,
      admin: false,
      folders: FOLDERS,
      bots: BOTS,
    });
    server.use(...fake.handlers);
    const view = draw();
    const user = userEvent.setup({ document });
    const renames = () =>
      fake.requests
        .filter((request) => request.method === "PATCH")
        .map((request) => request.body);

    await user.click(await view.findByRole("button", { name: ADD("My bots") }));
    await user.click(
      within(await view.findByRole("menu")).getByRole("menuitem", {
        name: "New folder here",
      }),
    );
    const field = await view.findByRole("textbox", { name: "Folder name" });
    await user.clear(field);
    await user.type(field, "経費");

    // Enter confirms the character and Escape closes the candidates. Chromium marks the press
    // `isComposing`; WebKit sends key code 229.
    for (const composing of [{ isComposing: true }, { keyCode: 229 }])
      fireEvent.keyDown(field, { key, ...composing });
    await settleReactWork();
    expect(renames()).toEqual([]);
    expect(view.getByRole("textbox", { name: "Folder name" })).toBe(field);
    expect((field as HTMLInputElement).value).toBe("経費");

    // An ordinary Enter still saves, once.
    await user.type(field, "{Enter}");
    expect(
      await view.findByRole("button", { name: /^経費, 0 Bots$/ }),
    ).toBeTruthy();
    expect(renames()).toEqual([{ name: "経費" }]);
  },
);

test("outside Bot admin the sidebar draws nothing and asks for no folders", async () => {
  const fake = botFoldersServer({
    botAdmin: false,
    admin: true,
    folders: FOLDERS,
    bots: BOTS,
  });
  server.use(...fake.handlers);
  const view = draw();

  await waitFor(() =>
    expect(fake.requests.map((request) => request.path)).toContain(
      "/api/v2/organizations/default/deployment",
    ),
  );
  await settleReactWork();
  expect(view.container.innerHTML).toBe("");
  expect(fake.requests.some((request) => request.path.includes("/bot-"))).toBe(
    false,
  );
});
