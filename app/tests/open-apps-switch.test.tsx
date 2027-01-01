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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OpenAppsSection } from "@/components/admin/controls/open-apps-section";
import type {
  AppsLockDownPreview,
  AppsTakenBack,
} from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { overviewResponse, SETTINGS_PATH } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Apps: Giving apps. Open by default. Turning it on opens apps at once; turning it off asks
 * first, and only then can the admin also take back what OpenBot gave Bots while apps were open. The
 * server is faked at the fetch boundary with the API's own answers, and keeps what is sent.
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

let lockedDown: boolean;
const writes: unknown[] = [];
/** Every time the dialog asked what locking down would take back. */
const previewAsks: string[] = [];
/** What the server answers previewAppsLockDown with, or a failed status; held until `release` when set. */
let preview: AppsLockDownPreview | number;
let held: Promise<void> | null = null;
let release: () => void = () => {};
/** What locking down took back, as a newer server counts it; absent from an older one. */
let takenBack: AppsTakenBack | undefined;

const APPS_SETTING_PATH = `${SETTINGS_PATH}/apps`;
const PREVIEW_PATH = `${SETTINGS_PATH}/apps/lock-down-preview`;

function holdPreview() {
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
}

function serving() {
  writes.length = 0;
  previewAsks.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === PREVIEW_PATH && method === "GET") {
      previewAsks.push(path);
      if (held) await held;
      return typeof preview === "number"
        ? Response.json(
            { title: "Something went wrong", status: preview },
            {
              status: preview,
              headers: { "content-type": "application/problem+json" },
            },
          )
        : Response.json(preview);
    }
    // The switch at its own address; the organization's settings never carry it.
    if (method === "PATCH" && path === SETTINGS_PATH)
      return Response.json({ error: "not this address" }, { status: 400 });
    if (path === APPS_SETTING_PATH) {
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { lockedDown: boolean };
        writes.push(body);
        const lockedOpenApps = body.lockedDown && !lockedDown;
        lockedDown = body.lockedDown;
        // Only the change that locked down apps that were open says what it took back.
        if (lockedOpenApps && takenBack)
          return Response.json({ lockedDown, takenBack });
      }
      return Response.json({ lockedDown });
    }
    const overview = overviewResponse(path, {});
    if (overview) return overview;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

/** The deployment as the server says it; `appsLockDownPreview` only where a test serves it. */
function deployment(appsLockDownPreview?: boolean) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    ...(appsLockDownPreview === undefined ? {} : { appsLockDownPreview }),
  });
}

beforeEach(() => {
  lockedDown = false;
  preview = { bots: 0, apps: [] };
  takenBack = undefined;
  held = null;
  queryClient.clear();
  deployment();
  serving();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: OpenAppsSection }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

const OPEN =
  "People's Bots can use every action available through their owners' connected accounts.";
const LOCKED =
  "An admin approves each connector request. Approval gives the Bot only the read-only actions.";

test("apps are open by default, and locking them down asks first and takes back nothing unless ticked", async () => {
  const { view, person } = await draw();
  const toggle = await view.findByRole("switch", {
    name: "Give Bots access automatically",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(view.getByText(OPEN)).toBeTruthy();

  // Turning it off asks, and sends nothing until confirmed.
  await person.click(toggle);
  const dialog = await view.findByRole("dialog", {
    name: "Require approval for connector access?",
  });
  expect(dialog).toBeTruthy();
  const box = view.getByRole("checkbox", {
    name: /Also take back access OpenBot gave automatically/,
  });
  expect(box.getAttribute("aria-checked")).toBe("false");
  expect(writes).toEqual([]);

  // Cancelling leaves apps open.
  await person.click(
    view.getByRole("button", { name: "Keep automatic access" }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("dialog", {
        name: "Require approval for connector access?",
      }),
    ).toBeNull(),
  );
  expect(writes).toEqual([]);
  expect(
    view
      .getByRole("switch", { name: "Give Bots access automatically" })
      .getAttribute("aria-checked"),
  ).toBe("true");

  // Confirmed without the box: locked down, nothing taken back.
  await person.click(
    view.getByRole("switch", { name: "Give Bots access automatically" }),
  );
  await person.click(
    await view.findByRole("button", { name: "Require approval" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ lockedDown: true, takeBackWhatOpenGave: false });
  await waitFor(() => expect(view.getByText(LOCKED)).toBeTruthy());
  expect(
    view
      .getByRole("switch", { name: "Give Bots access automatically" })
      .getAttribute("aria-checked"),
  ).toBe("false");

  // Turning it back on opens apps at once, with no dialog.
  await person.click(
    view.getByRole("switch", { name: "Give Bots access automatically" }),
  );
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({ lockedDown: false });
  expect(view.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(view.getByText(OPEN)).toBeTruthy());

  // Locked down again, this time taking back what open gave.
  await person.click(
    view.getByRole("switch", { name: "Give Bots access automatically" }),
  );
  await view.findByRole("dialog", {
    name: "Require approval for connector access?",
  });
  await person.click(
    view.getByRole("checkbox", {
      name: /Also take back access OpenBot gave automatically/,
    }),
  );
  await person.click(view.getByRole("button", { name: "Require approval" }));
  await waitFor(() => expect(writes).toHaveLength(3));
  expect(writes[2]).toEqual({ lockedDown: true, takeBackWhatOpenGave: true });
  await waitFor(() => expect(view.getByText(LOCKED)).toBeTruthy());
  // A server that doesn't say appsLockDownPreview is never asked for a count.
  expect(previewAsks).toEqual([]);
});

/*
 * Where the server says appsLockDownPreview, locking down takes each connector off the Bots whose
 * owners can no longer give it, and nothing comes back. The dialog says how many Bots lose which
 * connectors before the admin confirms, and Require approval waits for that count. The words under
 * test are the count, the connectors and the line that nothing comes back.
 */

const NOTHING_BACK = "Turning automatic access back on won't give it back.";

/** What an element says, a no-break space read as a space. */
function said(element: Element): string {
  return (element.textContent ?? "").replaceAll("\u00a0", " ");
}

async function openDialog() {
  const drawn = await draw();
  await drawn.person.click(
    await drawn.view.findByRole("switch", {
      name: "Give Bots access automatically",
    }),
  );
  const dialog = await drawn.view.findByRole("dialog", {
    name: "Require approval for connector access?",
  });
  return { ...drawn, dialog };
}

function confirmButton(view: Awaited<ReturnType<typeof draw>>["view"]) {
  return view.getByRole("button", {
    name: "Require approval",
  }) as HTMLButtonElement;
}

test("locking down says how many Bots lose which connectors, waits for the count, and asks afresh each time", async () => {
  deployment(true);
  preview = {
    bots: 3,
    apps: [
      { id: "github", name: "GitHub", bots: 2 },
      { id: "notion", name: "Notion", bots: 1 },
    ],
  };
  holdPreview();
  const { view, person, dialog } = await openDialog();

  // Asked, and Require approval waits while the count is on its way.
  await waitFor(() => expect(previewAsks).toHaveLength(1));
  expect(confirmButton(view).disabled).toBe(true);
  expect(said(dialog)).not.toContain("Bots lose");

  release();
  await waitFor(() =>
    expect(said(dialog)).toContain(
      "3 Bots lose access to connectors their owners can no longer give: GitHub (2), Notion (1).",
    ),
  );
  expect(said(dialog)).toContain(NOTHING_BACK);
  await waitFor(() => expect(confirmButton(view).disabled).toBe(false));
  expect(writes).toEqual([]);

  // Closed and opened again: the count is asked again, never drawn from the last time.
  held = null;
  preview = { bots: 1, apps: [{ id: "github", name: "GitHub", bots: 1 }] };
  await person.click(
    view.getByRole("button", { name: "Keep automatic access" }),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const again = await (async () => {
    await person.click(
      view.getByRole("switch", { name: "Give Bots access automatically" }),
    );
    return view.findByRole("dialog", {
      name: "Require approval for connector access?",
    });
  })();
  await waitFor(() => expect(previewAsks).toHaveLength(2));
  await waitFor(() =>
    expect(said(again)).toContain(
      "1 Bot loses access to connectors their owners can no longer give: GitHub (1).",
    ),
  );
  expect(said(again)).not.toContain("3 Bots lose");

  await person.click(confirmButton(view));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ lockedDown: true, takeBackWhatOpenGave: false });
});

test("when no Bot loses a connector, the dialog says nothing more", async () => {
  deployment(true);
  preview = { bots: 0, apps: [] };
  const { view, dialog } = await openDialog();
  await waitFor(() => expect(previewAsks).toHaveLength(1));
  await waitFor(() => expect(confirmButton(view).disabled).toBe(false));
  expect(said(dialog)).not.toMatch(/Bots? loses? access/);
  expect(said(dialog)).not.toContain(NOTHING_BACK);
  expect(view.queryByRole("alert")).toBeNull();
});

test("when the count can't be loaded, the dialog says so and still lets the admin go on", async () => {
  deployment(true);
  preview = 500;
  const { view, person, dialog } = await openDialog();
  const alert = await view.findByRole("alert", {}, { timeout: 8_000 });
  expect(dialog.contains(alert)).toBe(true);
  expect(said(dialog)).toContain(NOTHING_BACK);
  await waitFor(() => expect(confirmButton(view).disabled).toBe(false));
  await person.click(confirmButton(view));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ lockedDown: true, takeBackWhatOpenGave: false });
}, 15_000);

test("a server that doesn't say appsLockDownPreview is never asked for a count, and nothing is claimed", async () => {
  deployment(false);
  const { view, dialog } = await openDialog();
  expect(confirmButton(view).disabled).toBe(false);
  await settleReactWork();
  expect(previewAsks).toEqual([]);
  expect(said(dialog)).not.toContain(NOTHING_BACK);
});

/*
 * Once locked, the row says what the lock really took back: the server counts `takenBack` from what it
 * removed, so it is right even when a Bot was given a connector after the preview. The words under
 * test are the count and the connectors.
 */

async function lockDown(view: Awaited<ReturnType<typeof draw>>["view"]) {
  const person = userEvent.setup({ document });
  await person.click(
    await view.findByRole("switch", { name: "Give Bots access automatically" }),
  );
  await view.findByRole("dialog", {
    name: "Require approval for connector access?",
  });
  await waitFor(() => expect(confirmButton(view).disabled).toBe(false));
  await person.click(confirmButton(view));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(view.getByText(LOCKED)).toBeTruthy());
  return person;
}

test("after locking down, the row says how many Bots lost which connectors, from what the server took back", async () => {
  deployment(true);
  // The preview said one Bot; a second was given GitHub before the admin confirmed.
  preview = { bots: 1, apps: [{ id: "github", name: "GitHub", bots: 1 }] };
  takenBack = {
    bots: 3,
    apps: [
      { id: "github", name: "GitHub", bots: 2 },
      { id: "notion", name: "Notion", bots: 1 },
    ],
  };
  const { view } = await draw();
  const person = await lockDown(view);
  const status = await view.findByRole("status");
  expect(said(status)).toBe(
    "3 Bots lost access to connectors their owners can no longer give: GitHub (2), Notion (1).",
  );

  // Opened again: the result is of the lock, not of the setting, and goes with it.
  await person.click(
    view.getByRole("switch", { name: "Give Bots access automatically" }),
  );
  await waitFor(() => expect(writes).toHaveLength(2));
  await waitFor(() => expect(view.getByText(OPEN)).toBeTruthy());
  expect(view.queryByRole("status")).toBeNull();
});

test("a lock that took nothing back, or an older server that doesn't say, adds nothing to the row", async () => {
  deployment(true);
  takenBack = { bots: 0, apps: [] };
  const first = await draw();
  await lockDown(first.view);
  await settleReactWork();
  expect(first.view.queryByRole("status")).toBeNull();
  first.view.unmount();

  // An older server: no takenBack at all.
  lockedDown = false;
  writes.length = 0;
  takenBack = undefined;
  queryClient.clear();
  deployment(false);
  const second = await draw();
  await lockDown(second.view);
  await settleReactWork();
  expect(second.view.queryByRole("status")).toBeNull();
});
