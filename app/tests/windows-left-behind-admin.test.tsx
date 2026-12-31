import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { dateTimeFormat } from "@openbot/shared/time-text";
import {
  focusManager,
  MutationObserver,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  LeftBehindWindowsVmsSection,
  WindowsComputersSection,
} from "@/components/admin/controls/computer-sections";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  leftBehindWindowsVmsKey,
  windowsMachinesKey,
} from "@/lib/windows-computer/machines";
import { createMyWindowsComputerMutationOptions } from "@/lib/windows-computer/mutations";
import { queryClient } from "@/query-client";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Computers: the VMs OpenBot made and couldn't delete, so an admin deletes them in Azure.
 *
 * Drawn only in the team edition where the server keeps Windows computers, and not where the first
 * page is empty and the last. Each row names the VM (with Copy), who it was for, when it was made
 * and last tried, and why that try failed. Show more reads the next page, one at a time, each shown
 * as the server answered it. The server is faked at the fetch boundary with the API's own answers.
 */

beforeAll(() => GlobalRegistrator.register());
let clock: ReturnType<typeof queryClock> | undefined;
afterEach(() => {
  cleanup();
  clock?.stop();
  clock = undefined;
  focusManager.setFocused(undefined);
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const HEADING = "Left behind in Azure";
const LEFT_PATH = "/api/v2/organizations/default/windows-computers/left-behind";
const MACHINES_PATH = "/api/v2/organizations/default/windows-computers";
const SHOW_MORE = "Show more VMs left behind";
const TRY_AGAIN = "Try again";

type Vm = {
  vm: string;
  person?: { email: string; name: string | null };
  since: string;
  lastTriedAt: string;
  error: string;
};

const HOUR = 3_600_000;

const vm = (name: string, person?: Vm["person"]): Vm => ({
  vm: name,
  ...(person ? { person } : {}),
  since: "2026-11-20T09:00:00.000Z",
  lastTriedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
  error: `Azure refused to delete ${name} (AuthorizationFailed).`,
});

/** A Windows computer in the machines list, ready, always named Ada whatever the id. */
const machine = (personId: string) => ({
  personId,
  provider: "azure",
  state: "ready",
  stateSince: "2026-11-20T09:12:00.000Z",
  error: null as string | null,
  createdAt: "2026-11-20T09:00:00.000Z",
  createdBy: null,
  person: { email: "ada@example.com", name: "Ada Lovelace" },
});

/** Pages of the list, in order; the cursor of page n is `page-n`. */
let pages: Vm[][];
/** The Windows computers the machines list names. */
let machines: ReturnType<typeof machine>[];
let creation: "available" | "unavailable";
const calls: string[] = [];

function problem(status: number, detail: string, code: string) {
  return Response.json(
    {
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title: "Refused",
      status,
      detail,
      code,
      category: status === 404 ? "not_found" : "internal",
      retryable: status >= 500,
      requestId: "req_test",
    },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

function serving() {
  calls.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const removed = /\/people\/([^/]+)\/windows-computer$/.exec(url.pathname);
    if (removed && init?.method === "DELETE") {
      calls.push(`DELETE ${removed[1]}`);
      return Response.json(
        { ...machine(removed[1] ?? ""), state: "removing" },
        { status: 202 },
      );
    }
    if (url.pathname === LEFT_PATH) {
      const cursor = url.searchParams.get("cursor");
      const index = cursor ? Number(cursor.replace("page-", "")) : 0;
      calls.push(`GET left ${cursor ?? "first"}`);
      return Response.json({
        items: pages[index] ?? [],
        nextCursor: index + 1 < pages.length ? `page-${index + 1}` : null,
      });
    }
    if (url.pathname === MACHINES_PATH) {
      calls.push("GET machines");
      return Response.json({ machines, nextCursor: null, creation });
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

const capabilities = (more: Record<string, unknown>) => ({
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  ...more,
});

beforeEach(() => {
  pages = [[vm("openbot-win-ada", { email: "ada@example.com", name: "Ada" })]];
  creation = "available";
  machines = [];
  queryClient.clear();
  queryClient.setQueryData(
    deploymentKeys.capabilities(),
    capabilities({ edition: "team", managedWindowsComputers: true }),
  );
  serving();
});

/** The section alone, or (`withMachines`) under Windows computers, as Admin, Computers draws them. */
async function draw({ withMachines = false } = {}) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: withMachines
        ? () => (
            <>
              <WindowsComputersSection />
              <LeftBehindWindowsVmsSection />
            </>
          )
        : LeftBehindWindowsVmsSection,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/**
 * Waits for the list's first page and the machines read both to be answered, then for React to draw them, so a
 * section that is hidden is hidden for its own reason and not because a read is still on its way.
 */
async function answered() {
  await waitFor(() => {
    expect(queryClient.getQueryState(leftBehindWindowsVmsKey)?.status).toBe(
      "success",
    );
    expect(queryClient.getQueryState(windowsMachinesKey)?.status).toBe(
      "success",
    );
  });
  await settleReactWork();
}

test("hidden when nothing was left behind", async () => {
  pages = [[]];
  const view = await draw();
  await answered();
  expect(calls).toContain("GET left first");
  expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
});

test("hidden where OpenBot doesn't manage Windows computers (404)", async () => {
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(String(input), "http://localhost").pathname === LEFT_PATH
      ? problem(
          404,
          "OpenBot doesn't manage Windows computers here.",
          "NOT_FOUND",
        )
      : served(input, init)) as unknown as typeof fetch;
  const view = await draw();
  await answered();
  expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
});

for (const [where, more] of [
  [
    "outside the team edition",
    { edition: "personal", managedWindowsComputers: true },
  ],
  ["where the server doesn't keep Windows computers", { edition: "team" }],
] as const) {
  test(`hidden, and nothing asked, ${where}`, async () => {
    queryClient.setQueryData(deploymentKeys.capabilities(), capabilities(more));
    const view = await draw();
    await settleReactWork();
    expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
    expect(calls).toEqual([]);
  });
}

test("each row names the VM, who it was for, when it was made and last tried, and why it failed", async () => {
  pages = [
    [
      vm("openbot-win-ada", { email: "ada@example.com", name: "Ada Lovelace" }),
      vm("openbot-win-bob", { email: "bob@example.com", name: null }),
      vm("openbot-win-cy", { email: "cy@example.com", name: "" }),
      vm("openbot-win-gone"),
      vm("openbot-win-blank", { email: "", name: null }),
    ],
  ];
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  // The date never breaks inside itself (no-break spaces); the matcher reads them as spaces.
  const made = dateTimeFormat({ dateStyle: "medium" })
    .format(new Date("2026-11-20T09:00:00.000Z"))
    .replace(/\s/g, " ");
  const row = (name: string) => {
    const element = view.container.querySelector(`[data-vm="${name}"]`);
    if (!(element instanceof HTMLElement)) throw new Error(`no row ${name}`);
    return within(element);
  };
  const ada = row("openbot-win-ada");
  expect(ada.getByText("openbot-win-ada")).toBeTruthy();
  expect(ada.getByText(/Ada Lovelace/)).toBeTruthy();
  expect(ada.getByText(new RegExp(made))).toBeTruthy();
  expect(ada.getByText(/2 hours ago/)).toBeTruthy();
  expect(
    ada.getByText(
      "Azure refused to delete openbot-win-ada (AuthorizationFailed).",
    ),
  ).toBeTruthy();
  expect(
    ada.getByRole("button", { name: "Copy openbot-win-ada" }),
  ).toBeTruthy();
  // No name: the address they sign in with.
  expect(row("openbot-win-bob").getByText(/bob@example\.com/)).toBeTruthy();
  // A name left empty is no name either.
  expect(row("openbot-win-cy").getByText(/cy@example\.com/)).toBeTruthy();
  // No person: none was recorded, or they were deleted since; the API doesn't say which.
  expect(row("openbot-win-gone").getByText(/No person on record/)).toBeTruthy();
  // A person with neither a name nor an address is no one to name either, never a bare "For".
  expect(
    row("openbot-win-blank").getByText(/No person on record/),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: SHOW_MORE })).toBeNull();
});

test("a time the server sent that isn't a date leaves its part out, and the page still draws", async () => {
  pages = [
    [
      {
        ...vm("openbot-win-odd", { email: "ada@example.com", name: "Ada" }),
        since: "not a date",
        lastTriedAt: "not a date",
      },
    ],
  ];
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  const row = view.container.querySelector('[data-vm="openbot-win-odd"]');
  if (!(row instanceof HTMLElement)) throw new Error("no row");
  const meta = within(row).getByText(/Ada/).textContent ?? "";
  expect(meta).not.toMatch(/Made|Last tried|not a date/);
});

/** What the intro says OpenBot does next, from the section's own mark: keeps checking, never tries again, or not known. */
async function retrySaid(view: Awaited<ReturnType<typeof draw>>) {
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  return view.container
    .querySelector("[data-retry]")
    ?.getAttribute("data-retry");
}

test("says OpenBot keeps checking where it can still delete them", async () => {
  const view = await draw();
  await waitFor(async () =>
    expect(await retrySaid(view)).toBe("keeps-checking"),
  );
});

test("says nothing will try again where OpenBot can't manage Windows computers anymore", async () => {
  creation = "unavailable";
  const view = await draw();
  await waitFor(async () => expect(await retrySaid(view)).toBe("never"));
});

test("a `creation` this app doesn't know yet claims nothing about trying again", async () => {
  creation = "paused" as typeof creation;
  const view = await draw();
  await answered();
  await waitFor(async () => expect(await retrySaid(view)).toBe("unknown"));
});

test("drawn while the machines read is still on its way, claiming nothing about trying again", async () => {
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(String(input), "http://localhost").pathname === MACHINES_PATH
      ? new Promise<Response>(() => {})
      : served(input, init)) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-ada")).toBeTruthy();
  expect(await retrySaid(view)).toBe("unknown");
});

test("a machines read that failed claims nothing about trying again", async () => {
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(String(input), "http://localhost").pathname === MACHINES_PATH
      ? problem(500, "Something went wrong.", "INTERNAL_ERROR")
      : served(input, init)) as unknown as typeof fetch;
  const view = await draw();
  await waitFor(
    () =>
      expect(queryClient.getQueryState(windowsMachinesKey)?.status).toBe(
        "error",
      ),
    { timeout: 8_000 },
  );
  await settleReactWork();
  expect(await retrySaid(view)).toBe("unknown");
}, 15_000);

test("Show more reads one page at a time, a page the server answered empty included", async () => {
  pages = [[vm("openbot-win-1")], [], [vm("openbot-win-3")]];
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  expect(view.queryByText("openbot-win-3")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  await waitFor(() => expect(calls).toContain("GET left page-1"));
  // The empty page is shown as it is: no new rows, and Show more goes on.
  const more = await view.findByRole("button", { name: SHOW_MORE });
  await waitFor(() => expect(more.hasAttribute("disabled")).toBe(false));
  expect(view.container.querySelectorAll("[data-vm]")).toHaveLength(1);
  expect(calls).not.toContain("GET left page-2");
  await userEvent.click(more);
  expect(await view.findByText("openbot-win-3")).toBeTruthy();
  expect(view.getByText("openbot-win-1")).toBeTruthy();
  expect(calls.filter((call) => call.startsWith("GET left"))).toEqual([
    "GET left first",
    "GET left page-1",
    "GET left page-2",
  ]);
  // The end of the list: nothing more to show.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: SHOW_MORE })).toBeNull(),
  );
});

test("Show more says it is loading by its name while the next page is on its way", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let release: (() => void) | undefined;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.searchParams.get("cursor") === "page-1")
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  const loading = await view.findByRole("button", {
    name: "Loading more VMs left behind",
  });
  expect(loading.hasAttribute("disabled")).toBe(true);
  expect(view.queryByRole("button", { name: SHOW_MORE })).toBeNull();
  await waitFor(() => expect(release).toBeDefined());
  release?.();
  expect(await view.findByText("openbot-win-2")).toBeTruthy();
});

test("a Show more that fails keeps the rows, says so in place, and can be pressed again", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let failing = true;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (failing && url.searchParams.get("cursor") === "page-1")
      return problem(
        404,
        "OpenBot doesn't manage Windows computers here.",
        "NOT_FOUND",
      );
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  expect(await view.findByRole("alert", {}, { timeout: 8_000 })).toBeTruthy();
  expect(view.getByText("openbot-win-1")).toBeTruthy();
  expect(view.queryByText("openbot-win-2")).toBeNull();
  // Show more is the way to try again: no second button that does the same.
  expect(view.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
  failing = false;
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  expect(await view.findByText("openbot-win-2")).toBeTruthy();
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
}, 15_000);

test("an empty first page with a cursor draws the intro and Show more, with no rows yet", async () => {
  pages = [[], [vm("openbot-win-2")]];
  const view = await draw();
  const more = await view.findByRole("button", { name: SHOW_MORE });
  expect(view.getByRole("heading", { name: HEADING })).toBeTruthy();
  expect(view.container.querySelector("[data-retry]")).toBeTruthy();
  expect(view.container.querySelectorAll("[data-vm]")).toHaveLength(0);
  expect(calls.filter((call) => call.startsWith("GET left"))).toEqual([
    "GET left first",
  ]);
  await userEvent.click(more);
  expect(await view.findByText("openbot-win-2")).toBeTruthy();
});

/** The failure the section shows, from its own mark, checked not to tell the admin to try again: no retry mends it. */
function loopSaid(view: Awaited<ReturnType<typeof draw>>, alert: HTMLElement) {
  expect(view.queryByRole("button", { name: SHOW_MORE })).toBeNull();
  expect(alert.textContent).not.toMatch(/try again/i);
  expect(view.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
  expect(alert.getAttribute("data-failure")).toBe("looped");
}

test("a cursor the server hands back again stops the reads, is not tried again, and says the server sent the list in a loop", async () => {
  let asked = 0;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === MACHINES_PATH)
        return Response.json({ machines: [], nextCursor: null, creation });
      asked += 1;
      return Response.json({ items: [], nextCursor: "same" });
    }) as unknown as typeof fetch;
    const view = await draw();
    // The first page, empty, is shown as it is.
    await userEvent.click(await view.findByRole("button", { name: SHOW_MORE }));
    loopSaid(view, await view.findByRole("alert", {}, { timeout: 8_000 }));
    // The first page and the one it pointed at, once: a server that loops answers the same however often it is asked.
    expect(asked).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
}, 15_000);

test("a later page that points back at a page already read lists its own VMs, then says the server sent the list in a loop, with no Show more", async () => {
  const next: Record<string, [string, string | null]> = {
    first: ["openbot-win-1", "A"],
    A: ["openbot-win-2", "B"],
    B: ["openbot-win-3", "A"],
  };
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === MACHINES_PATH)
        return Response.json({ machines: [], nextCursor: null, creation });
      const cursor = url.searchParams.get("cursor") ?? "first";
      calls.push(`GET left ${cursor}`);
      const [name, nextCursor] = next[cursor] ?? ["", null];
      return Response.json({ items: [vm(name)], nextCursor });
    }) as unknown as typeof fetch;
    const view = await draw();
    expect(await view.findByText("openbot-win-1")).toBeTruthy();
    await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
    expect(await view.findByText("openbot-win-2")).toBeTruthy();
    await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
    loopSaid(view, await view.findByRole("alert", {}, { timeout: 8_000 }));
    expect(view.getByText("openbot-win-3")).toBeTruthy();
    expect(calls.filter((call) => call === "GET left A")).toHaveLength(1);
    expect(view.container.querySelectorAll("[data-vm]")).toHaveLength(3);
  } finally {
    warn.mockRestore();
  }
}, 15_000);

test("a VM the server names on two pages is listed once", async () => {
  pages = [
    [vm("openbot-win-1"), vm("openbot-win-2")],
    [vm("openbot-win-2"), vm("openbot-win-3")],
  ];
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  expect(await view.findByText("openbot-win-3")).toBeTruthy();
  expect(
    [...view.container.querySelectorAll("[data-vm]")].map((row) =>
      row.getAttribute("data-vm"),
    ),
  ).toEqual(["openbot-win-1", "openbot-win-2", "openbot-win-3"]);
});

test("says so in place when the list can't be read", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === MACHINES_PATH)
      return Response.json({ machines: [], nextCursor: null, creation });
    return problem(500, "Something went wrong.", "INTERNAL_ERROR");
  }) as unknown as typeof fetch;
  const view = await draw();
  expect(
    await view.findByRole("heading", { name: HEADING }, { timeout: 8_000 }),
  ).toBeTruthy();
  const alert = await view.findByRole("alert");
  expect(alert.getAttribute("data-failure")).toBe("failed");
  expect(alert.getAttribute("data-read")).toBe("first");
  expect(view.getByRole("button", { name: TRY_AGAIN })).toBeTruthy();
  expect(view.queryByRole("button", { name: SHOW_MORE })).toBeNull();
}, 15_000);

const leftReads = () =>
  calls.filter((call) => call === "GET left first").length;

test("while the page is open the list is read again every five minutes and when the window is focused", async () => {
  clock = queryClock();
  focusManager.setFocused(true);
  pages = [[vm("openbot-win-1"), vm("openbot-win-2")]];
  const view = await draw();
  await clock.pass(10);
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  expect(leftReads()).toBe(1);
  // OpenBot's sweep deleted one.
  pages = [[vm("openbot-win-2")]];
  await clock.pass(4 * 60_000);
  expect(leftReads()).toBe(1);
  await clock.pass(60_000);
  expect(leftReads()).toBe(2);
  await waitFor(() => expect(view.queryByText("openbot-win-1")).toBeNull());
  expect(view.getByText("openbot-win-2")).toBeTruthy();
  // The admin deleted the last one in Azure, then came back to the window.
  pages = [[]];
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await clock.pass(10);
  expect(leftReads()).toBe(3);
  await waitFor(() =>
    expect(view.queryByRole("heading", { name: HEADING })).toBeNull(),
  );
  // Nothing on the list: nothing to take off it, so the clock stops.
  await clock.pass(15 * 60_000);
  expect(leftReads()).toBe(3);
});

test("where nothing will try them again, the list is not read again on the clock, only when the window is focused", async () => {
  clock = queryClock();
  focusManager.setFocused(true);
  creation = "unavailable";
  const view = await draw();
  await clock.pass(10);
  await waitFor(async () => expect(await retrySaid(view)).toBe("never"));
  expect(leftReads()).toBe(1);
  await clock.pass(15 * 60_000);
  expect(leftReads()).toBe(1);
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await clock.pass(10);
  expect(leftReads()).toBe(2);
});

test("where an empty first page with a cursor shows no rows, the list is not read again on the clock", async () => {
  clock = queryClock();
  focusManager.setFocused(true);
  pages = [[], [vm("openbot-win-1")]];
  const view = await draw();
  await clock.pass(10);
  expect(await view.findByRole("button", { name: SHOW_MORE })).toBeTruthy();
  await waitFor(async () =>
    expect(await retrySaid(view)).toBe("keeps-checking"),
  );
  expect(leftReads()).toBe(1);
  // Nothing on screen to take off.
  await clock.pass(15 * 60_000);
  expect(leftReads()).toBe(1);
});

test("where `creation` is a value this app doesn't know, the list is not read again on the clock", async () => {
  clock = queryClock();
  focusManager.setFocused(true);
  creation = "paused" as typeof creation;
  const view = await draw();
  await clock.pass(10);
  await answered();
  await waitFor(async () => expect(await retrySaid(view)).toBe("unknown"));
  expect(leftReads()).toBe(1);
  await clock.pass(15 * 60_000);
  expect(leftReads()).toBe(1);
});

for (const [how, ended] of [
  ["deletes its VM", () => []],
  [
    "fails",
    () => [
      {
        ...machine("ada"),
        state: "removing",
        error: "Azure refused to delete the VM.",
      },
    ],
  ],
] as const) {
  test(`a Windows computer removed above has the list read again once its removal ${how} in the background, not before`, async () => {
    clock = queryClock();
    machines = [machine("ada")];
    const view = await draw({ withMachines: true });
    await clock.pass(10);
    expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
    await answered();
    expect(leftReads()).toBe(1);
    await userEvent.click(await view.findByRole("button", { name: /^Remove/ }));
    const dialog = await view.findByRole("dialog");
    // The server answers 202 and removes it in the background, so it is listed as being removed for now.
    machines = [{ ...machine("ada"), state: "removing" }];
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(calls).toContain("DELETE ada"));
    await clock.pass(10);
    await settleReactWork();
    expect(leftReads()).toBe(1);
    // Still being removed at the next look: nothing has been left behind yet.
    await clock.pass(15_000);
    await settleReactWork();
    expect(leftReads()).toBe(1);
    machines = [...ended()];
    await clock.pass(15_000);
    await waitFor(() => expect(leftReads()).toBe(2));
    // Exactly once: a later machines read sees nothing end again.
    await clock.pass(15_000);
    await settleReactWork();
    await clock.pass(15_000);
    await settleReactWork();
    expect(leftReads()).toBe(2);
  });
}

test("a Show more still on its way when a removal ends lands its rows, and the list is read again after it", async () => {
  clock = queryClock();
  machines = [machine("ada")];
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let release: (() => void) | undefined;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.searchParams.get("cursor") === "page-1" && !release)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw({ withMachines: true });
  await clock.pass(10);
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await answered();
  await userEvent.click(await view.findByRole("button", { name: /^Remove/ }));
  const dialog = await view.findByRole("dialog");
  machines = [{ ...machine("ada"), state: "removing" }];
  await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls).toContain("DELETE ada"));
  await clock.pass(10);
  await settleReactWork();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  await waitFor(() => expect(release).toBeDefined());
  // The removal ends while that page is still on its way.
  machines = [];
  await clock.pass(15_000);
  await settleReactWork();
  release?.();
  expect(await view.findByText("openbot-win-2")).toBeTruthy();
  // Show more's page lands first, then the read again goes over it too.
  await waitFor(() =>
    expect(calls.filter((call) => call.startsWith("GET left"))).toEqual([
      "GET left first",
      "GET left page-1",
      "GET left first",
      "GET left page-1",
    ]),
  );
  await settleReactWork();
  expect(view.getByText("openbot-win-1")).toBeTruthy();
  expect(view.getByText("openbot-win-2")).toBeTruthy();
});

test("a read again on focus still on its way when a removal ends is let finish, and the list is read once more after it", async () => {
  clock = queryClock();
  focusManager.setFocused(true);
  machines = [machine("ada")];
  let release: (() => void) | undefined;
  let holding = false;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (holding && url.pathname === LEFT_PATH) {
      holding = false;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw({ withMachines: true });
  await clock.pass(10);
  expect(await view.findByText("openbot-win-ada")).toBeTruthy();
  await answered();
  await userEvent.click(await view.findByRole("button", { name: /^Remove/ }));
  const dialog = await view.findByRole("dialog");
  machines = [{ ...machine("ada"), state: "removing" }];
  await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls).toContain("DELETE ada"));
  await clock.pass(10);
  await settleReactWork();
  // The window comes back: the list is read again, and that read is held on its way.
  holding = true;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(release).toBeDefined());
  // The removal ends (its VM left behind) while that read is still on its way.
  pages = [[vm("openbot-win-ada"), vm("openbot-win-left")]];
  machines = [];
  await clock.pass(15_000);
  await settleReactWork();
  release?.();
  // The read on its way finishes, then the list is read once more, which brings the VM the removal left behind.
  expect(await view.findByText("openbot-win-left")).toBeTruthy();
  await waitFor(() => expect(leftReads()).toBe(3));
  await clock.pass(10);
  await settleReactWork();
  expect(leftReads()).toBe(3);
});

for (const [change, then, said] of [
  [
    "OpenBot stops being set up to manage Windows computers",
    () => {
      creation = "unavailable";
    },
    "never",
  ],
  [
    "the Windows computers read fails",
    () => {
      const served = global.fetch;
      global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input), "http://localhost").pathname === MACHINES_PATH
          ? problem(500, "Something went wrong.", "INTERNAL_ERROR")
          : served(input, init)) as unknown as typeof fetch;
    },
    "unknown",
  ],
] as const) {
  test(`when ${change} while the page is open, the intro follows and the list is no longer read on the clock`, async () => {
    clock = queryClock();
    focusManager.setFocused(true);
    const view = await draw({ withMachines: true });
    await clock.pass(10);
    await waitFor(async () =>
      expect(await retrySaid(view)).toBe("keeps-checking"),
    );
    expect(leftReads()).toBe(1);
    then();
    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: windowsMachinesKey });
    });
    // Long enough for the machines read and its one retry.
    await clock.pass(10);
    await clock.pass(5_000);
    await clock.pass(10);
    await waitFor(async () => expect(await retrySaid(view)).toBe(said));
    // The list is still on screen, but nothing takes VMs off it on the clock now.
    await clock.pass(15 * 60_000);
    await settleReactWork();
    expect(leftReads()).toBe(1);
    expect(view.getByText("openbot-win-ada")).toBeTruthy();
  });
}

test("Show more can't be pressed while the list is read again in the background, and doesn't say it is loading", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let release: (() => void) | undefined;
  let holding = false;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (
      holding &&
      url.pathname === LEFT_PATH &&
      !url.searchParams.has("cursor")
    )
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  expect(
    view.getByRole("button", { name: SHOW_MORE }).hasAttribute("disabled"),
  ).toBe(false);
  holding = true;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(release).toBeDefined());
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: SHOW_MORE }).hasAttribute("disabled"),
    ).toBe(true),
  );
  expect(
    view.queryByRole("button", { name: "Loading more VMs left behind" }),
  ).toBeNull();
  holding = false;
  release?.();
  const more = await view.findByRole("button", { name: SHOW_MORE });
  await waitFor(() => expect(more.hasAttribute("disabled")).toBe(false));
});

test("a read again goes over every page shown, a page the server answered empty included", async () => {
  pages = [[vm("openbot-win-1")], [], [vm("openbot-win-3")]];
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  await waitFor(() => expect(calls).toContain("GET left page-1"));
  const more = await view.findByRole("button", { name: SHOW_MORE });
  await waitFor(() => expect(more.hasAttribute("disabled")).toBe(false));
  await userEvent.click(more);
  expect(await view.findByText("openbot-win-3")).toBeTruthy();
  calls.length = 0;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() =>
    expect(calls.filter((call) => call.startsWith("GET left"))).toEqual([
      "GET left first",
      "GET left page-1",
      "GET left page-2",
    ]),
  );
  await settleReactWork();
  expect(view.getByText("openbot-win-1")).toBeTruthy();
  expect(view.getByText("openbot-win-3")).toBeTruthy();
});

test("a read again that fails keeps the rows and says the list may be out of date", async () => {
  const view = await draw();
  expect(await view.findByText("openbot-win-ada")).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
  global.fetch = (async () =>
    problem(
      500,
      "Something went wrong.",
      "INTERNAL_ERROR",
    )) as unknown as typeof fetch;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  expect(await view.findByRole("alert", {}, { timeout: 8_000 })).toBeTruthy();
  expect(view.getByText("openbot-win-ada")).toBeTruthy();
}, 15_000);

test("a change to the person's own Windows computer doesn't cancel a Show more on its way, nor read the list again", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let release: (() => void) | undefined;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/windows-computer/machine")) {
      calls.push("POST machine");
      return Response.json(
        { ...machine("me"), state: "creating" },
        { status: 202 },
      );
    }
    if (url.searchParams.get("cursor") === "page-1" && !release)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => {
    await new MutationObserver(
      queryClient,
      createMyWindowsComputerMutationOptions(queryClient),
    ).mutate();
  });
  expect(calls).toContain("POST machine");
  release?.();
  expect(await view.findByText("openbot-win-2")).toBeTruthy();
  await settleReactWork();
  expect(calls.filter((call) => call.startsWith("GET left"))).toEqual([
    "GET left first",
    "GET left page-1",
  ]);
});

for (const [start, first] of [
  [
    "the first page was empty and the last",
    () => Response.json({ items: [], nextCursor: null }),
  ],
  [
    "the last good answer was the not-managed 404",
    () =>
      problem(
        404,
        "OpenBot doesn't manage Windows computers here.",
        "NOT_FOUND",
      ),
  ],
] as const) {
  test(`a read again that fails while nothing is listed keeps the section hidden: ${start}`, async () => {
    const served = global.fetch;
    let failing = false;
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input), "http://localhost").pathname !== LEFT_PATH)
        return served(input, init);
      calls.push("GET left first");
      return failing
        ? problem(500, "Something went wrong.", "INTERNAL_ERROR")
        : first();
    }) as unknown as typeof fetch;
    const view = await draw();
    await answered();
    expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
    failing = true;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(
      () =>
        expect(queryClient.getQueryState(leftBehindWindowsVmsKey)?.status).toBe(
          "error",
        ),
      { timeout: 8_000 },
    );
    await settleReactWork();
    expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  }, 15_000);
}

/** The one failure the section shows, checked to be the only one. */
async function oneFailure(view: Awaited<ReturnType<typeof draw>>) {
  const alert = await view.findByRole("alert", {}, { timeout: 8_000 });
  expect(view.getAllByRole("alert")).toHaveLength(1);
  return alert;
}

/** Whether `one` is drawn after the last row, where a failed Show more is said. */
const afterTheRows = (
  view: Awaited<ReturnType<typeof draw>>,
  one: HTMLElement,
) => {
  const rows = view.container.querySelectorAll("[data-vm]");
  const last = rows[rows.length - 1];
  return (
    last !== undefined &&
    (last.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  );
};

test("a failed Show more says so under the rows while a read again is on its way, never that the list may be out of date", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let release: (() => void) | undefined;
  let holding = false;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.searchParams.get("cursor") === "page-1")
      return problem(500, "Something went wrong.", "INTERNAL_ERROR");
    if (holding && url.pathname === LEFT_PATH)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  expect(afterTheRows(view, await oneFailure(view))).toBe(true);
  holding = true;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(release).toBeDefined());
  await settleReactWork();
  const still = await oneFailure(view);
  expect(afterTheRows(view, still)).toBe(true);
  expect(still.getAttribute("data-read")).toBe("more");
  holding = false;
  release?.();
  await settleReactWork();
}, 15_000);

test("while the list may be out of date, Show more can't be pressed until a read again works", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let failing = false;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    failing && new URL(String(input), "http://localhost").pathname === LEFT_PATH
      ? problem(500, "Something went wrong.", "INTERNAL_ERROR")
      : served(input, init)) as unknown as typeof fetch;
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  failing = true;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  const failed = await oneFailure(view);
  await settleReactWork();
  expect(
    view.getByRole("button", { name: SHOW_MORE }).hasAttribute("disabled"),
  ).toBe(true);
  expect(failed.getAttribute("data-read")).toBe("again");
  failing = false;
  await userEvent.click(view.getByRole("button", { name: TRY_AGAIN }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  const more = view.getByRole("button", { name: SHOW_MORE });
  await waitFor(() => expect(more.hasAttribute("disabled")).toBe(false));
}, 15_000);

test("a list the server sent in a loop stays said, with no Show more, after a read again that works", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.searchParams.get("cursor") === "page-1") {
      calls.push("GET left page-1");
      return Response.json({
        items: [vm("openbot-win-2")],
        nextCursor: "page-1",
      });
    }
    return served(input, init);
  }) as unknown as typeof fetch;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const view = await draw();
    expect(await view.findByText("openbot-win-1")).toBeTruthy();
    await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
    loopSaid(view, await oneFailure(view));
    calls.length = 0;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(calls).toContain("GET left first"));
    await waitFor(() =>
      expect(
        queryClient.isFetching({ queryKey: leftBehindWindowsVmsKey }),
      ).toBe(0),
    );
    await settleReactWork();
    loopSaid(view, await oneFailure(view));
    // The read again went over the page that loops too, and stopped there.
    expect(calls.filter((call) => call.startsWith("GET left"))).toEqual([
      "GET left first",
      "GET left page-1",
    ]);
  } finally {
    warn.mockRestore();
  }
}, 15_000);

test("a failed first read and a failed read again each have Try again, which reads the list again", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
  let failing = true;
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (failing && url.pathname === LEFT_PATH)
      return problem(500, "Something went wrong.", "INTERNAL_ERROR");
    return served(input, init);
  }) as unknown as typeof fetch;
  const view = await draw();
  // The first read.
  await view.findByRole("alert", {}, { timeout: 8_000 });
  failing = false;
  await userEvent.click(view.getByRole("button", { name: TRY_AGAIN }));
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  // A read again.
  failing = true;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await view.findByRole("alert", {}, { timeout: 8_000 });
  failing = false;
  const reads = leftReads();
  await userEvent.click(view.getByRole("button", { name: TRY_AGAIN }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(leftReads()).toBe(reads + 1);
}, 30_000);

test("a read again that meets a cursor handed back again keeps the rows and says the server sent the list in a loop", async () => {
  pages = [[vm("openbot-win-1")], [vm("openbot-win-2")], [vm("openbot-win-3")]];
  const view = await draw();
  expect(await view.findByText("openbot-win-1")).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
  expect(await view.findByText("openbot-win-2")).toBeTruthy();
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.searchParams.get("cursor") === "page-1") {
      calls.push("GET left page-1");
      return Response.json({
        items: [vm("openbot-win-2")],
        nextCursor: "page-1",
      });
    }
    return served(input, init);
  }) as unknown as typeof fetch;
  calls.length = 0;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    loopSaid(view, await view.findByRole("alert", {}, { timeout: 8_000 }));
    expect(view.getByText("openbot-win-1")).toBeTruthy();
    expect(view.getByText("openbot-win-2")).toBeTruthy();
    // Not tried again: a server that loops answers the same however often it is asked.
    await settleReactWork();
    expect(calls.filter((call) => call === "GET left page-1")).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
}, 15_000);

test("a read again answered 404 hides the rows already shown, with nothing to say", async () => {
  const view = await draw();
  expect(await view.findByText("openbot-win-ada")).toBeTruthy();
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(String(input), "http://localhost").pathname === LEFT_PATH
      ? problem(
          404,
          "OpenBot doesn't manage Windows computers here.",
          "NOT_FOUND",
        )
      : served(input, init)) as unknown as typeof fetch;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() =>
    expect(view.queryByRole("heading", { name: HEADING })).toBeNull(),
  );
  expect(view.queryByRole("alert")).toBeNull();
});

for (const [answer, status, asked] of [
  ["a refusal no retry can fix (400)", 400, 1],
  ["a refusal no retry can fix (a 404 on Show more's page)", 404, 1],
  ["a timeout (408)", 408, 2],
  ["a server error (500)", 500, 2],
] as const) {
  test(`${answer} is asked ${asked === 1 ? "once, never again by itself" : "once more by itself"}`, async () => {
    pages = [[vm("openbot-win-1")], [vm("openbot-win-2")]];
    const served = global.fetch;
    // A 404 only on a later page: on the first it is the not-managed answer, nothing to show.
    const failing = status === 404 ? "page-1" : "first";
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (
        url.pathname === LEFT_PATH &&
        (url.searchParams.get("cursor") ?? "first") === failing
      ) {
        calls.push(`GET left ${failing}`);
        return problem(status, "Refused.", "REFUSED");
      }
      return served(input, init);
    }) as unknown as typeof fetch;
    const view = await draw();
    if (failing === "page-1") {
      expect(await view.findByText("openbot-win-1")).toBeTruthy();
      await userEvent.click(view.getByRole("button", { name: SHOW_MORE }));
    }
    await oneFailure(view);
    await settleReactWork();
    expect(calls.filter((call) => call === `GET left ${failing}`)).toHaveLength(
      asked,
    );
  }, 15_000);
}

for (const read of ["first", "again"] as const) {
  test(`OpenBot holding off (a 503 that says when to ask again) on the ${read} read is said calmly, as the sections beside it say it, with no Try again`, async () => {
    const served = global.fetch;
    let holding = read === "first";
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      holding &&
      new URL(String(input), "http://localhost").pathname === LEFT_PATH
        ? Response.json(
            {
              title: "Unavailable",
              status: 503,
              detail:
                "OpenBot is moving this organization. Try again in a moment.",
              code: "UNAVAILABLE",
            },
            {
              status: 503,
              headers: {
                "content-type": "application/problem+json",
                "Retry-After": "30",
              },
            },
          )
        : served(input, init)) as unknown as typeof fetch;
    const view = await draw();
    if (read === "again") {
      expect(await view.findByText("openbot-win-ada")).toBeTruthy();
      holding = true;
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
    }
    const said = await oneFailure(view);
    await settleReactWork();
    // Still an alert, as the sections beside it keep it, but never in the red the app keeps for what failed.
    expect(said.className).not.toMatch(/destructive/);
    expect(said.querySelector("[data-held]")).toBeTruthy();
    // The app's client asks again by itself after the time the server gave.
    expect(view.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    expect(said.getAttribute("data-failure")).toBe("held");
  });
}
