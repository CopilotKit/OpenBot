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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WindowsComputersSection } from "@/components/admin/controls/computer-sections";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  windowsMachinesKey,
  windowsMachinesQueryOptions,
} from "@/lib/windows-computer/machines";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Computers: the Windows computers OpenBot made for people.
 *
 * Each row says where its computer is: being created, ready, failed (with Retry) or being removed.
 * Removing asks first. Where the list isn't there (404), or OpenBot can't make Windows computers and
 * made none, nothing is drawn. Where it can't make them and made some, they are listed with Forget,
 * which says the VM stays in Azure. The server is faked at the fetch boundary with the API's own answers.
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

const HEADING = "Windows computers";
const LIST_PATH = "/api/v2/organizations/default/windows-computers";

type Machine = {
  personId: string;
  provider: "azure";
  state: string;
  stateSince: string;
  error: string | null;
  createdAt: string;
  createdBy: string | null;
  /** Who it is for, from an OpenBot whose list names them. */
  person?: { email: string; name: string | null };
};

const machine = (
  personId: string,
  state: string,
  error: string | null = null,
): Machine => ({
  personId,
  provider: "azure",
  state,
  stateSince: "2026-11-20T09:12:00.000Z",
  error,
  createdAt: "2026-11-20T09:00:00.000Z",
  createdBy: null,
});

const NAMES: Record<string, string> = { ada: "Ada Lovelace", bob: "Bob Kahn" };

/** Pages of the list, in order; the cursor of page n is `page-n`. */
let pages: Machine[][];
let creation: "available" | "unavailable";
let refusal: { status: number; detail: string; code: string } | undefined;
/** Whether people make their own Windows computer, as the server last saved it. */
let selfService: boolean;
const SETTINGS_PATH =
  "/api/v2/organizations/default/settings/windows-computers";
const SELF_SERVICE = "People make their own Windows computer";
const calls: string[] = [];

/** A refusal in the server's own problem shape (common.yaml `Problem`), code and all. */
function problem(status: number, detail: string, code: string) {
  const category =
    status === 404
      ? "not_found"
      : status === 409
        ? "conflict"
        : status === 503
          ? "dependency"
          : "internal";
  return Response.json(
    {
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title: "Refused",
      status,
      detail,
      code,
      category,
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
    const method = init?.method ?? "GET";
    if (url.pathname === LIST_PATH) {
      const cursor = url.searchParams.get("cursor");
      const index = cursor ? Number(cursor.replace("page-", "")) : 0;
      calls.push(`GET list ${cursor ?? "first"}`);
      return Response.json({
        machines: pages[index] ?? [],
        nextCursor: index + 1 < pages.length ? `page-${index + 1}` : null,
        creation,
      });
    }
    if (url.pathname === SETTINGS_PATH) {
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { selfService: boolean };
        const key = new Headers(init?.headers).get("idempotency-key");
        calls.push(
          `PATCH settings ${JSON.stringify(body)} ${key ? "keyed" : "unkeyed"}`,
        );
        selfService = body.selfService;
      } else calls.push("GET settings");
      return Response.json({
        selfService,
        selfServiceDefault: false,
        available: creation === "available",
      });
    }
    const person = /\/people\/([^/]+)$/.exec(url.pathname);
    if (person && method === "GET") {
      calls.push(`GET person ${person[1]}`);
      return Response.json({
        person: {
          id: person[1],
          email: `${person[1]}@example.com`,
          name: NAMES[person[1] ?? ""] ?? null,
          image: null,
          role: "member",
          providers: [],
          lastSignedInAt: null,
          revoked: false,
          configuredAdmin: false,
        },
      });
    }
    const forgetOf = /\/people\/([^/]+)\/windows-computer\/forget$/.exec(
      url.pathname,
    );
    if (forgetOf && method === "POST") {
      calls.push(`FORGET ${forgetOf[1]}`);
      if (refusal) return problem(refusal.status, refusal.detail, refusal.code);
      // Refused where OpenBot can delete the VM: remove it instead.
      if (creation === "available")
        return problem(
          409,
          "OpenBot can delete this Windows computer's VM. Remove it instead.",
          "WINDOWS_COMPUTER_REMOVABLE",
        );
      return new Response(null, { status: 204 });
    }
    const machineOf = /\/people\/([^/]+)\/windows-computer$/.exec(url.pathname);
    if (machineOf && (method === "POST" || method === "DELETE")) {
      calls.push(`${method} ${machineOf[1]}`);
      if (refusal) return problem(refusal.status, refusal.detail, refusal.code);
      // Refused where OpenBot can't delete the VM: forget it instead.
      if (method === "DELETE" && creation === "unavailable")
        return problem(
          503,
          "OpenBot can't delete this Windows computer's VM here. Forget it instead.",
          "WINDOWS_COMPUTER_REMOVAL_UNAVAILABLE",
        );
      return Response.json(
        machine(
          machineOf[1] ?? "",
          method === "POST" ? "creating" : "removing",
        ),
        { status: 202 },
      );
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  pages = [[machine("ada", "ready")]];
  creation = "available";
  refusal = undefined;
  selfService = false;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    managedWindowsComputers: true,
  });
  serving();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: WindowsComputersSection }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("hidden where OpenBot can't make Windows computers and made none", async () => {
  creation = "unavailable";
  pages = [[]];
  const view = await draw();
  await waitFor(() =>
    expect(queryClient.getQueryState(windowsMachinesKey)?.status).toBe(
      "success",
    ),
  );
  await settleReactWork();
  expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
});

test("hidden, and the list never asked for, where the server doesn't keep Windows computers", async () => {
  // A deployment whose answer has no managedWindowsComputers: a server from before it, or one
  // without Windows computers at all.
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const asked: string[] = [];
  global.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return problem(404, "Not found.", "NOT_FOUND");
  }) as unknown as typeof fetch;
  const view = await draw();
  await settleReactWork();
  expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(asked.filter((url) => url.includes("windows-computers"))).toEqual([]);
});

test("says so when the list can't be read", async () => {
  global.fetch = (async () =>
    problem(
      500,
      "Something went wrong.",
      "INTERNAL_ERROR",
    )) as unknown as typeof fetch;
  const view = await draw();
  expect(
    await view.findByRole("heading", { name: HEADING }, { timeout: 8_000 }),
  ).toBeTruthy();
  expect((await view.findByRole("alert")).textContent).toBeTruthy();
});

test("says what the section does", async () => {
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  expect(
    view.getByText(
      "OpenBot creates each person's Windows computer on your Azure. Removing one deletes the VM and its disk.",
    ),
  ).toBeTruthy();
});

test("says so when there are no Windows computers yet", async () => {
  pages = [[]];
  const view = await draw();
  expect(
    await view.findByText(
      "No Windows computers yet. Create one for a person on People.",
    ),
  ).toBeTruthy();
});

test("each row says where its computer is", async () => {
  pages = [
    [
      machine("ada", "creating"),
      machine("bob", "ready"),
      machine("cy", "failed", "Quota exceeded"),
      machine("di", "removing"),
    ],
  ];
  const view = await draw();
  expect(
    await view.findByText("Creating. This takes a few minutes."),
  ).toBeTruthy();
  expect(view.getByText("Ready")).toBeTruthy();
  expect(view.getByText("Couldn't create it. Quota exceeded")).toBeTruthy();
  expect(view.getByText("Removing…")).toBeTruthy();
  expect(await view.findByText("Ada Lovelace")).toBeTruthy();
  expect(view.getByRole("button", { name: /^Retry/ })).toBeTruthy();
});

test("the admin list names sleeping and waking", async () => {
  pages = [[machine("ada", "sleeping"), machine("bob", "waking")]];
  const view = await draw();
  expect(await view.findByText("Asleep")).toBeTruthy();
  expect(view.getByText("Waking up")).toBeTruthy();
});

test("a sleeping row says why its wake failed once, and a ready row why its last sleep did", async () => {
  const deadline = "It didn't wake. Asking again starts it again.";
  const refused =
    "Azure could not complete the request (OperationNotAllowed): Operation 'deallocate' is not allowed while the VM is being updated.";
  pages = [
    [machine("ada", "sleeping", deadline), machine("bob", "ready", refused)],
  ];
  const view = await draw();
  const asleep = await view.findByText(/^Asleep\./);
  expect(asleep.textContent).toBe(
    `Asleep. ${deadline} They can wake it again from their Windows computer page.`,
  );
  expect(asleep.textContent).not.toContain("Couldn't wake it. It didn't wake.");
  expect(
    view.getByText(
      `Ready. ${refused} OpenBot tries to put it to sleep again when it's next idle.`,
    ),
  ).toBeTruthy();
});

test("a long reason shows whole and wraps", async () => {
  const unspaced = `Azure could not complete the request: /subscriptions/${"0".repeat(36)}/resourceGroups/openbot/providers/Microsoft.Compute/virtualMachines/openbot-ada-${"a".repeat(40)}`;
  pages = [[machine("ada", "sleeping", unspaced)]];
  const view = await draw();
  const row = await view.findByText(/^Asleep\./);
  expect(row.getAttribute("data-slot")).toBe("item-description");
  expect(row.className).toContain("line-clamp-none");
  expect(row.className).toContain("[overflow-wrap:anywhere]");
});

test("shows the machines of every page", async () => {
  pages = [[machine("ada", "ready")], [machine("bob", "creating")]];
  const view = await draw();
  expect(await view.findByText("Ada Lovelace")).toBeTruthy();
  expect(await view.findByText("Bob Kahn")).toBeTruthy();
  expect(calls).toContain("GET list first");
  expect(calls).toContain("GET list page-1");
});

test("each row is named by the list itself, with no request per person", async () => {
  pages = [
    [
      {
        ...machine("ada", "ready"),
        person: { email: "ada@example.com", name: "Ada Lovelace" },
      },
      {
        ...machine("bob", "creating"),
        person: { email: "bob@example.com", name: null },
      },
    ],
  ];
  const view = await draw();
  expect(await view.findByText("Ada Lovelace")).toBeTruthy();
  // Nothing has named Bob: his address stands in, as People shows him.
  expect(await view.findByText("bob@example.com")).toBeTruthy();
  await settleReactWork();
  expect(calls.filter((call) => call.startsWith("GET person"))).toEqual([]);
});

test("an OpenBot whose list doesn't name the person is asked per row", async () => {
  pages = [[machine("ada", "ready")]];
  const view = await draw();
  expect(await view.findByText("Ada Lovelace")).toBeTruthy();
  expect(calls).toContain("GET person ada");
});

test("Retry asks OpenBot to make it again", async () => {
  pages = [[machine("ada", "failed", "Quota exceeded")]];
  const view = await draw();
  await userEvent.click(await view.findByRole("button", { name: /^Retry/ }));
  await waitFor(() => expect(calls).toContain("POST ada"));
});

test("Remove asks first, then removes", async () => {
  const view = await draw();
  await userEvent.click(await view.findByRole("button", { name: /^Remove/ }));
  const dialog = await view.findByRole("dialog");
  expect(
    within(dialog).getByText("Remove Ada Lovelace's Windows computer?"),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(
      "The VM and its disk are deleted. Anything on it is lost.",
    ),
  ).toBeTruthy();
  expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
  await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls).toContain("DELETE ada"));
});

test("a removal that failed says why and can be removed again", async () => {
  pages = [[machine("ada", "removing", "Azure refused the delete")]];
  const view = await draw();
  expect(
    await view.findByText("Couldn't remove it. Azure refused the delete"),
  ).toBeTruthy();
  expect(view.queryByText("Removing…")).toBeNull();
  await userEvent.click(await view.findByRole("button", { name: /^Remove/ }));
  const dialog = await view.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls).toContain("DELETE ada"));
});

test("where OpenBot can't make them anymore, the ones it made are listed, and Forget says the VM stays", async () => {
  creation = "unavailable";
  pages = [
    [
      machine("ada", "failed", "Quota exceeded"),
      machine(
        "bob",
        "removing",
        "This OpenBot isn't set up to manage Windows computers, so the VM wasn't deleted.",
      ),
    ],
  ];
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  expect(await view.findByText("Ada Lovelace")).toBeTruthy();
  expect(await view.findByText("Bob Kahn")).toBeTruthy();
  // Nothing can be made here, so nothing is offered to be made again.
  expect(view.queryByRole("button", { name: /^Retry/ })).toBeNull();
  expect(view.queryByRole("button", { name: /^Remove/ })).toBeNull();

  await userEvent.click(
    await view.findByRole("button", {
      name: "Forget Ada Lovelace's Windows computer",
    }),
  );
  const dialog = await view.findByRole("dialog");
  expect(
    within(dialog).getByText("Forget Ada Lovelace's Windows computer?"),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(/stays in Azure and is still billed/),
  ).toBeTruthy();
  expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
  await userEvent.click(within(dialog).getByRole("button", { name: "Forget" }));
  await waitFor(() => expect(calls).toContain("FORGET ada"));
  expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
  // Answered 204: nothing went wrong, and the list is read again.
  await waitFor(() =>
    expect(calls.filter((call) => call === "GET list first").length).toBe(2),
  );
  expect(view.queryByRole("alert")).toBeNull();
});

test("a page from before Azure was set up again can't forget a computer OpenBot can now delete", async () => {
  creation = "unavailable";
  const view = await draw();
  await userEvent.click(
    await view.findByRole("button", {
      name: "Forget Ada Lovelace's Windows computer",
    }),
  );
  // Meanwhile the settings came back: the server refuses the forget.
  creation = "available";
  const dialog = await view.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Forget" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    "Remove it instead.",
  );
  // The list is read again, and the row offers Remove now.
  expect(
    await view.findByRole("button", {
      name: "Remove Ada Lovelace's Windows computer",
    }),
  ).toBeTruthy();
  expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
});

test("a page from before Azure was taken away can't remove a computer it can only forget now", async () => {
  const view = await draw();
  await userEvent.click(
    await view.findByRole("button", {
      name: "Remove Ada Lovelace's Windows computer",
    }),
  );
  // Meanwhile the settings went: the server refuses the remove.
  creation = "unavailable";
  const dialog = await view.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    "Forget it instead.",
  );
  // The list is read again, and the row offers Forget now.
  expect(
    await view.findByRole("button", {
      name: "Forget Ada Lovelace's Windows computer",
    }),
  ).toBeTruthy();
});

test("a refusal is said under the row it was made on", async () => {
  pages = [
    [machine("ada", "failed", "Quota exceeded"), machine("bob", "ready")],
  ];
  refusal = {
    status: 409,
    detail: "OpenBot can't make another one now.",
    code: "WINDOWS_COMPUTER_LIMIT",
  };
  const view = await draw();
  await userEvent.click(await view.findByRole("button", { name: /^Retry/ }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("OpenBot can't make another one now.");
  expect(alert.closest("[data-person]")?.getAttribute("data-person")).toBe(
    "ada",
  );
});

test("the list refetches only while a computer is being made, woken or removed", () => {
  const interval = windowsMachinesQueryOptions().refetchInterval as (query: {
    state: { data?: { machines: { state: string; error?: string }[] } };
  }) => number | false;
  const of = (...states: string[]) =>
    interval({
      state: { data: { machines: states.map((state) => ({ state })) } },
    });
  expect(of("ready", "creating")).toBe(15_000);
  expect(of("ready", "removing")).toBe(15_000);
  expect(of("ready", "waking")).toBe(15_000);
  expect(of("ready", "sleeping")).toBe(false);
  expect(of("ready", "failed")).toBe(false);
  expect(
    interval({
      state: {
        data: { machines: [{ state: "removing", error: "Could not remove" }] },
      },
    }),
  ).toBe(false);
  expect(interval({ state: {} })).toBe(false);
});

/** The deployment's answer where organizations here may let people make their own Windows computer. */
function offeringSelfService() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    managedWindowsComputers: true,
    windowsComputerSelfService: true,
  });
}

test("an admin lets people make their own Windows computer, and the switch shows what was saved", async () => {
  offeringSelfService();
  const view = await draw();
  const toggle = await view.findByRole("switch", { name: SELF_SERVICE });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await userEvent.click(toggle);
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: SELF_SERVICE })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(calls).toContain('PATCH settings {"selfService":true} keyed');
  expect(selfService).toBe(true);
  // And back off.
  await userEvent.click(view.getByRole("switch", { name: SELF_SERVICE }));
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: SELF_SERVICE })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(calls).toContain('PATCH settings {"selfService":false} keyed');
});

test("an organization that already lets people make their own shows the switch on", async () => {
  offeringSelfService();
  selfService = true;
  const view = await draw();
  expect(
    (await view.findByRole("switch", { name: SELF_SERVICE })).getAttribute(
      "aria-checked",
    ),
  ).toBe("true");
});

test("a refused change says the server's words and keeps the saved value", async () => {
  offeringSelfService();
  const view = await draw();
  const toggle = await view.findByRole("switch", { name: SELF_SERVICE });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === SETTINGS_PATH && init?.method === "PATCH")
      return problem(403, "Only an admin can change this.", "ADMIN_ONLY");
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  await userEvent.click(toggle);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Only an admin can change this.",
  );
  expect(
    view
      .getByRole("switch", { name: SELF_SERVICE })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

test("no switch, and the setting never asked for, where the deployment doesn't offer it", async () => {
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  await settleReactWork();
  expect(view.queryByRole("switch", { name: SELF_SERVICE })).toBeNull();
  expect(calls.filter((call) => call.includes("settings"))).toEqual([]);
});

test("no switch where OpenBot can't make Windows computers now, though it still lists the ones it made", async () => {
  // Azure taken away: the section says OpenBot can't create them, so a switch saying a person can would be untrue.
  offeringSelfService();
  selfService = true;
  creation = "unavailable";
  pages = [[machine("ada", "ready")]];
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  expect(await view.findByText("Ada Lovelace")).toBeTruthy();
  await settleReactWork();
  expect(view.queryByRole("switch", { name: SELF_SERVICE })).toBeNull();
});
