import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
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
import userEvent from "@testing-library/user-event";
import { WindowsAllowlistSection } from "@/components/admin/controls/computer-sections";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { SETTINGS_PATH } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Computers: the programs Bots may use on Windows computers.
 *
 * Off, OpenBot sends no list and each Windows computer keeps the one it was installed with. On, the
 * list here replaces every computer's own, even when empty. Where this OpenBot has no Windows
 * computers (the setting's own `available` is false) the section isn't drawn. The setting has its own
 * address, apart from the other settings. The server is faked at the fetch boundary with the API's
 * own answers.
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

const ALLOWLIST_PATH = `${SETTINGS_PATH}/windows-allowlist`;

let allowlist: { enabled: boolean; apps: string[] };
let windowsOn: boolean;
const writes: unknown[] = [];

/**
 * The server's change, as it makes it (settings-operations.ts, `changeWindowsAllowlist`): every part
 * a change leaves out keeps what is stored now; `apps` replaces the list; `addApps` and `removeApps`
 * change only the programs they name.
 */
function applied(
  stored: typeof allowlist,
  change: {
    enabled?: boolean;
    apps?: string[];
    addApps?: string[];
    removeApps?: string[];
  },
): typeof allowlist {
  const drop = new Set(change.removeApps ?? []);
  return {
    enabled: change.enabled ?? stored.enabled,
    apps: [
      ...new Set([
        ...(change.apps ?? stored.apps).filter((app) => !drop.has(app)),
        ...(change.addApps ?? []),
      ]),
    ],
  };
}

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path !== ALLOWLIST_PATH)
      return Response.json({ error: "not served" }, { status: 404 });
    if ((init?.method ?? "GET") === "PATCH") {
      const body = JSON.parse(String(init?.body));
      writes.push(body);
      allowlist = applied(allowlist, body);
    }
    return Response.json({ ...allowlist, available: windowsOn });
  }) as unknown as typeof fetch;
}

/** A server that takes only what changes (`partialWindowsAllowlistChanges`). */
function takingChanges() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    partialWindowsAllowlistChanges: true,
  });
}

beforeEach(() => {
  allowlist = { enabled: false, apps: [] };
  windowsOn = true;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  serving();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: WindowsAllowlistSection }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const HEADING = "Programs Bots may use on Windows computers";

test("hidden where Windows computers are off", async () => {
  windowsOn = false;
  const view = await draw();
  await waitFor(() =>
    expect(
      queryClient.getQueryState(["enterprise", "windows-allowlist"])?.status,
    ).toBe("success"),
  );
  await settleReactWork();
  expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
  expect(view.queryByRole("switch")).toBeNull();
});

test("says so when the list can't be read, instead of leaving the section out", async () => {
  global.fetch = (async () =>
    Response.json(
      {
        type: "about:blank",
        title: "Server error",
        status: 500,
        detail: "Something went wrong on the server.",
      },
      {
        status: 500,
        headers: { "content-type": "application/problem+json" },
      },
    )) as unknown as typeof fetch;
  const view = await draw();
  // A failed read is asked once more before it is said (query-client.ts).
  expect(
    await view.findByRole("heading", { name: HEADING }, { timeout: 8_000 }),
  ).toBeTruthy();
  expect((await view.findByRole("alert")).textContent).toBeTruthy();
  expect(view.queryByRole("switch")).toBeNull();
});

test("off, says each computer keeps its own list", async () => {
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  const toggle = view.getByRole("switch", { name: HEADING });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    view.getByText(
      "Off: each Windows computer keeps the programs it was installed with.",
    ),
  ).toBeTruthy();
});

test("turning it on saves an empty list", async () => {
  const view = await draw();
  fireEvent.click(await view.findByRole("switch", { name: HEADING }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ enabled: true, apps: [] });
  expect(
    await view.findByText("Bots can't use any program until you add one."),
  ).toBeTruthy();
});

/** Opens the dialog from the last row and gives back its program field. */
async function openAdd(
  view: Awaited<ReturnType<typeof draw>>,
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(await view.findByRole("button", { name: /Add a program/ }));
  return view.findByRole("textbox", { name: "Program" });
}

test("adding a program lower-cases it and refuses a path", async () => {
  allowlist = { enabled: true, apps: [] };
  serving();
  const view = await draw();
  const user = userEvent.setup({ document });
  const field = await openAdd(view, user);

  await user.type(field, "C:\\x\\a.exe");
  await user.click(view.getByRole("button", { name: "Add" }));
  expect(
    await view.findByText(
      "Enter the program's file name, like notepad.exe, without a folder.",
    ),
  ).toBeTruthy();
  expect(writes).toHaveLength(0);

  await user.clear(field);
  await user.type(field, "Notepad.EXE");
  await user.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ enabled: true, apps: ["notepad.exe"] });
  expect(await view.findByText("notepad.exe")).toBeTruthy();
  // Saved, the dialog closes.
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("a program whose name has characters beyond letters and digits can be added", async () => {
  allowlist = { enabled: true, apps: [] };
  serving();
  const view = await draw();
  const user = userEvent.setup({ document });
  await user.type(await openAdd(view, user), "Notepad++.EXE");
  await user.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ enabled: true, apps: ["notepad++.exe"] });
});

test("a refused save stays in the dialog and says why", async () => {
  allowlist = { enabled: true, apps: [] };
  serving();
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    (init?.method ?? "GET") === "PATCH"
      ? Response.json(
          {
            type: "about:blank",
            title: "Invalid request",
            status: 400,
            detail:
              "Enter a program's file name, like notepad.exe, without a folder.",
          },
          {
            status: 400,
            headers: { "content-type": "application/problem+json" },
          },
        )
      : served(input, init)) as unknown as typeof fetch;
  const view = await draw();
  const user = userEvent.setup({ document });
  await user.type(await openAdd(view, user), "calc.exe");
  await user.click(view.getByRole("button", { name: "Add" }));
  const dialog = await view.findByRole("dialog");
  expect(
    await within(dialog).findByText(
      "Enter a program's file name, like notepad.exe, without a folder.",
    ),
  ).toBeTruthy();
});

/** Another tab, or another admin, changes the list at the server, as the screen there does. */
async function elsewhere(change: Record<string, unknown>) {
  await fetch(ALLOWLIST_PATH, {
    method: "PATCH",
    body: JSON.stringify(change),
  });
}

/*
 * The list open in two tabs. The other adds a program; this tab, still showing the list as it read
 * it, takes another program off. It used to send the whole list as it had read it, which put the
 * other tab's program off again with no warning. Each press sends only its own change.
 */
test("taking a program off keeps one another tab added since", async () => {
  allowlist = { enabled: true, apps: ["notepad.exe", "calc.exe"] };
  serving();
  takingChanges();
  const view = await draw();
  const remove = await view.findByRole("button", { name: "Remove calc.exe" });
  await elsewhere({ addApps: ["excel.exe"] });

  fireEvent.click(remove);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({ removeApps: ["calc.exe"] });
  expect(allowlist).toEqual({
    enabled: true,
    apps: ["notepad.exe", "excel.exe"],
  });
  expect(await view.findByText("excel.exe")).toBeTruthy();
});

test("adding a program, or turning the list off, keeps one another tab added since", async () => {
  allowlist = { enabled: true, apps: ["notepad.exe"] };
  serving();
  takingChanges();
  const view = await draw();
  const user = userEvent.setup({ document });
  const field = await openAdd(view, user);
  await elsewhere({ addApps: ["excel.exe"] });

  await user.type(field, "word.exe");
  await user.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({ addApps: ["word.exe"] });
  expect(allowlist.apps).toEqual(["notepad.exe", "excel.exe", "word.exe"]);
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

  await elsewhere({ addApps: ["paint.exe"] });
  fireEvent.click(view.getByRole("switch", { name: HEADING }));
  await waitFor(() => expect(writes).toHaveLength(4));
  expect(writes[3]).toEqual({ enabled: false });
  expect(allowlist).toEqual({
    enabled: false,
    apps: ["notepad.exe", "excel.exe", "word.exe", "paint.exe"],
  });
});
