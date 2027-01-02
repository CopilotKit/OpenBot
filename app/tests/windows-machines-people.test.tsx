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
import { deploymentKeys } from "@/lib/deployment/queries";
import { windowsMachinesKey } from "@/lib/windows-computer/machines";
import { queryClient } from "@/query-client";
import { Route } from "@/routes/_authed/admin/people";
import { ME_PATH, meResponse, PEOPLE_PATH, personBody } from "./accounts-api";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, People: a person's Windows computer. Where this OpenBot can make Windows computers, a
 * person with none gets Create Windows computer, and a person with one shows its state. Where it
 * can't (or the list can't be read) the row is as it was. A refusal is said under the row it was
 * made on. The server is faked at the fetch boundary with the API's own answers.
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

const dana = { id: "dana", email: "dana@acme.test", name: "Dana Whitfield" };
const sam = { id: "sam", email: "sam@acme.test", name: "Sam Ortiz" };
const MACHINES_PATH = "/api/v2/organizations/default/windows-computers";
const SAMS_PATH = `${PEOPLE_PATH}/sam/windows-computer`;

let creation: "available" | "unavailable";
let machines: Array<Record<string, unknown>>;
let machinesStatus: number;
let machinesAsked = 0;
let refusal: { status: number; code: string; detail: string } | null;
const posts: string[] = [];

function machineFor(personId: string, state: string) {
  return {
    personId,
    provider: "azure",
    state,
    stateSince: "2026-01-01T00:00:00.000Z",
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    createdBy: "dana",
  };
}

beforeEach(() => {
  creation = "available";
  machines = [];
  machinesStatus = 200;
  machinesAsked = 0;
  refusal = null;
  posts.length = 0;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    managedWindowsComputers: true,
  });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    const method = init?.method ?? "GET";
    if (path === ME_PATH)
      return meResponse({ user: { ...dana, role: "admin" } });
    if (path === PEOPLE_PATH)
      return Response.json({
        people: [dana, sam].map((one) => personBody(one)),
        nextCursor: null,
      });
    if (path === MACHINES_PATH) {
      machinesAsked += 1;
      if (machinesStatus !== 200)
        return Response.json(
          { detail: "not served" },
          { status: machinesStatus },
        );
      return Response.json({ machines, nextCursor: null, creation });
    }
    if (path === `${PEOPLE_PATH}/sam/revoke-access` && method === "POST") {
      posts.push(path);
      // While OpenBot has made Sam a Windows computer, removing Sam is refused.
      return Response.json(
        {
          type: "https://open.bot/errors/windows-computer-still-there",
          title: "The Windows computer is still there.",
          status: 409,
          detail:
            "OpenBot made Sam Ortiz a Windows computer here. Remove or forget it under Computers first.",
          code: "WINDOWS_COMPUTER_STILL_THERE",
          category: "conflict",
          retryable: false,
          requestId: "req_test",
        },
        {
          status: 409,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    if (path === SAMS_PATH && method === "POST") {
      posts.push(path);
      if (refusal)
        return Response.json(
          {
            type: `https://open.bot/errors/${refusal.code.toLowerCase().replaceAll("_", "-")}`,
            title: "Refused",
            status: refusal.status,
            detail: refusal.detail,
            code: refusal.code,
            category: "conflict",
            retryable: false,
            requestId: "req_test",
          },
          {
            status: refusal.status,
            headers: { "content-type": "application/problem+json" },
          },
        );
      machines = [machineFor("sam", "creating")];
      return Response.json(machines[0], { status: 202 });
    }
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});

async function draw() {
  const router = createRouter({
    routeTree: routeTreeWith(createRootRoute(), [real(Route)]),
    history: createMemoryHistory({ initialEntries: ["/admin/people"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const CREATE = "Create Windows computer";

async function listed(view: Awaited<ReturnType<typeof draw>>) {
  await view.findByText("Sam Ortiz");
  await waitFor(() =>
    expect(queryClient.getQueryState(windowsMachinesKey)?.status).not.toBe(
      "pending",
    ),
  );
  await settleReactWork();
}

test("hidden where this OpenBot can't create Windows computers", async () => {
  creation = "unavailable";
  const view = await draw();
  await listed(view);
  expect(view.queryByRole("button", { name: CREATE })).toBeNull();
});

test("where it can't create them anymore, the one it made still shows, and none is offered", async () => {
  creation = "unavailable";
  machines = [{ ...machineFor("sam", "failed"), error: "Quota exceeded" }];
  const view = await draw();
  expect(
    await view.findByText(
      /Windows computer: Couldn't create it. Quota exceeded/,
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: CREATE })).toBeNull();
});

test("hidden where the Windows computers can't be read", async () => {
  machinesStatus = 404;
  const view = await draw();
  await view.findByText("Sam Ortiz");
  // A failed read is asked once more before it is given up (query-client.ts).
  await waitFor(
    () =>
      expect(queryClient.getQueryState(windowsMachinesKey)?.status).toBe(
        "error",
      ),
    { timeout: 8_000 },
  );
  await settleReactWork();
  expect(view.queryByRole("button", { name: CREATE })).toBeNull();
});

test("the Windows computers are never asked for where the server doesn't keep them", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const view = await draw();
  await view.findByText("Sam Ortiz");
  await settleReactWork();
  expect(machinesAsked).toBe(0);
  expect(view.queryByRole("button", { name: CREATE })).toBeNull();
});

/** Press a row's Create, then the question's Create: it makes a VM that is billed, so it asks first. */
async function confirmCreate(
  view: ReturnType<typeof render>,
  row: HTMLElement,
) {
  fireEvent.click(row);
  const question = await view.findByRole("dialog");
  expect(question.textContent).toContain("billed");
  expect(posts).toHaveLength(0);
  fireEvent.click(within(question).getByRole("button", { name: "Create" }));
}

test("Create asks first, and Cancel makes nothing", async () => {
  const view = await draw();
  const buttons = await view.findAllByRole("button", { name: CREATE });
  fireEvent.click(buttons[1]);
  const question = await view.findByRole("dialog");
  expect(question.textContent).toContain(
    "Create a Windows computer for Sam Ortiz?",
  );
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await settleReactWork();
  expect(posts).toHaveLength(0);
});

test("a person with none gets Create Windows computer, which asks and then reads Creating", async () => {
  const view = await draw();
  const buttons = await view.findAllByRole("button", { name: CREATE });
  expect(buttons).toHaveLength(2);
  await confirmCreate(view, buttons[1]);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(
    await view.findByText(/Creating\. This takes a few minutes\./),
  ).toBeTruthy();
  expect(view.getAllByRole("button", { name: CREATE })).toHaveLength(1);
});

test("a person with one shows its state and isn't offered another", async () => {
  machines = [machineFor("sam", "ready")];
  const view = await draw();
  await view.findAllByRole("button", { name: CREATE });
  expect(await view.findByText(/Windows computer: Ready/)).toBeTruthy();
  expect(view.getAllByRole("button", { name: CREATE })).toHaveLength(1);
});

test.each([
  ["sleeping", "Asleep"],
  ["waking", "Waking up"],
])("a %s Windows computer reads %s, as Computers does", async (state, said) => {
  machines = [machineFor("sam", state)];
  const view = await draw();
  expect(
    await view.findByText(new RegExp(`Windows computer: ${said}$`)),
  ).toBeTruthy();
});

/** What the server writes when a wake passes its deadline (operations.ts WAKE_DEADLINE_ERROR). */
const WAKE_DEADLINE = "It didn't wake. Asking again starts it again.";
/** Azure's reason for a sleep it refused, as the server words it (azure-errors.ts). */
const SLEEP_REFUSED =
  "Azure could not complete the request (OperationNotAllowed): Operation 'deallocate' is not allowed while the VM is being updated.";

test.each([
  [
    "sleeping",
    WAKE_DEADLINE,
    `Asleep. ${WAKE_DEADLINE} They can wake it again from their Windows computer page.`,
  ],
  [
    "ready",
    SLEEP_REFUSED,
    `Ready. ${SLEEP_REFUSED} OpenBot tries to put it to sleep again when it's next idle.`,
  ],
])(
  "a %s Windows computer with an error says why once, and what happens next",
  async (state, error, said) => {
    machines = [{ ...machineFor("sam", state), error }];
    const view = await draw();
    expect(await view.findByText(`Windows computer: ${said}`)).toBeTruthy();
  },
);

test("a wake past its deadline is said once", async () => {
  machines = [{ ...machineFor("sam", "sleeping"), error: WAKE_DEADLINE }];
  const view = await draw();
  const row = await view.findByText(/^Windows computer: Asleep\./);
  expect(row.textContent).not.toContain("Couldn't wake it. It didn't wake.");
});

test("a long reason shows whole and wraps, as on Computers", async () => {
  const unspaced = `Azure could not complete the request: /subscriptions/${"0".repeat(36)}/resourceGroups/openbot/providers/Microsoft.Compute/virtualMachines/openbot-sam-${"a".repeat(40)}`;
  machines = [{ ...machineFor("sam", "sleeping"), error: unspaced }];
  const view = await draw();
  const row = await view.findByText(/^Windows computer: Asleep\./);
  expect(row.getAttribute("data-slot")).toBe("item-description");
  // ItemDescription cuts at two lines unless told otherwise; a long id has no space to break at.
  expect(row.className).toContain("line-clamp-none");
  expect(row.className).toContain("[overflow-wrap:anywhere]");
  expect(row.textContent).toContain(unspaced);
});

test("a refusal is said where it was made", async () => {
  refusal = {
    status: 409,
    code: "WINDOWS_COMPUTER_CONNECTED_BY_HAND",
    detail: "Sam connected their own Windows computer.",
  };
  const view = await draw();
  const buttons = await view.findAllByRole("button", { name: CREATE });
  await confirmCreate(view, buttons[1]);
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(
    "Sam connected their own Windows computer.",
  );
  expect(view.queryByText(/Creating\./)).toBeNull();
});

test("a Windows computer that couldn't be removed says why", async () => {
  machines = [{ ...machineFor("sam", "removing"), error: "Azure refused" }];
  const view = await draw();
  expect(
    await view.findByText(
      /Windows computer: Couldn't remove it\. Azure refused/,
    ),
  ).toBeTruthy();
});

test("a failed Windows computer says it the way Computers does", async () => {
  machines = [{ ...machineFor("sam", "failed"), error: "Quota exceeded" }];
  const view = await draw();
  expect(
    await view.findByText(
      /Windows computer: Couldn't create it\. Quota exceeded/,
    ),
  ).toBeTruthy();
});

test("removing a person OpenBot made a Windows computer for says, in the dialog, to remove it first", async () => {
  machines = [machineFor("sam", "ready")];
  const view = await draw();
  await listed(view);
  fireEvent.click(view.getByRole("button", { name: "Remove Sam Ortiz" }));
  const dialog = await view.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert.textContent).toContain(
    "OpenBot made Sam Ortiz a Windows computer here. Remove or forget it under Computers first.",
  );
  expect(posts).toContain(`${PEOPLE_PATH}/sam/revoke-access`);
  expect(view.queryByRole("dialog")).not.toBeNull();
});
