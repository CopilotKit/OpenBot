import { formatDate } from "@openbot/shared/time-text";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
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
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ComputersPage } from "@/components/manage/computers-page";
import type {
  ComputerRetention,
  WorkspaceSnapshots,
} from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Computer page says when OpenBot will remove, or removed, the files and browser sign-ins of
 * a computer no Bot has used, as GitHub Codespaces marks a stopped codespace "Expiring in N days".
 *
 * Drawn for real: the page with its own queries and the generated client, against a server stand-in
 * at the API's addresses. The page warns in the last 7 days, says nothing further out or where this
 * OpenBot never removes unused computers, and says it happened once it has.
 */

const ORGANIZATION = "/api/v2/organizations/default";
const COMPUTERS_PATH = `${ORGANIZATION}/computers`;
const HOST_ACCESS_PATH = `${ORGANIZATION}/people/me/host-access`;
const BOT = "fernhill-guide";
const RETENTION_PATH = `${COMPUTERS_PATH}/${BOT}/retention`;
const SNAPSHOTS_PATH = `${COMPUTERS_PATH}/${BOT}/workspace-snapshots`;

const DAY_MS = 24 * 60 * 60 * 1000;

/** `days` from now, at midday UTC, so the day is the same one in every time zone the suite runs in. */
function daysFromNow(days: number): string {
  const day = new Date(Date.now() + days * DAY_MS);
  day.setUTCHours(12, 0, 0, 0);
  return day.toISOString();
}

/** The day as the page writes it. */
function shown(iso: string): string {
  return formatDate(iso, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

function retention(
  overrides: Partial<ComputerRetention> = {},
): ComputerRetention {
  return {
    computer: "person:ada",
    removeUnusedAfterDays: 30,
    unusedSince: null,
    removesAt: null,
    removedAt: null,
    ...overrides,
  };
}

const COPIES: WorkspaceSnapshots = {
  computer: "person:ada",
  available: true,
  canRestore: true,
  snapshots: [],
  restore: null,
};

/** The server: who is asking, and the computer's retention and copies. */
function serve(answer: ComputerRetention) {
  const reads: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ botComputers: true });
    if (path === ME_PATH)
      return meResponse({ user: { id: "ada", name: "Ada", role: "member" } });
    if (path === HOST_ACCESS_PATH)
      return Response.json({
        connected: false,
        desktop: false,
        grants: [],
        pending: [],
      });
    if (path === SNAPSHOTS_PATH) return Response.json(COPIES);
    if (path === RETENTION_PATH) {
      reads.push(url.search);
      return Response.json(answer);
    }
    return Response.json({ detail: "Not here." }, { status: 404 });
  }) as typeof fetch;
  return { reads };
}

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The Bot's Computer page, in the app's one query client, as the app draws it. */
function draw() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <ComputersPage agentId={BOT} />,
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** Once the page has read the retention and drawn the rest, whatever notice it would draw is drawn. */
async function settled(
  view: ReturnType<typeof draw>,
  server: ReturnType<typeof serve>,
) {
  await view.findByRole("heading", { name: "Saved copies" });
  await waitFor(() => expect(server.reads.length).toBeGreaterThan(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

function notice(view: ReturnType<typeof draw>) {
  return view.container.querySelector('[data-slot="computer-retention"]');
}

describe("when an unused computer is removed", () => {
  test("warns in the last 7 days, with the day, why, and how to keep it", async () => {
    const unusedSince = daysFromNow(-25);
    const removesAt = daysFromNow(5);
    const server = serve(retention({ unusedSince, removesAt }));
    const view = draw();
    await settled(view, server);

    // Named by its title (the Alert primitive), so it is found by its role and that name.
    const shownNotice = view.getByRole("alert", {
      name: `This computer's files and browser sign-ins will be removed on ${shown(removesAt)}.`,
    });
    expect(shownNotice).toBe(notice(view) as HTMLElement);
    expect(shownNotice?.getAttribute("data-variant")).toBe("warning");
    expect(shownNotice?.textContent).toContain(
      `This computer's files and browser sign-ins will be removed on ${shown(removesAt)}.`,
    );
    expect(shownNotice?.textContent).toContain(
      `No Bot has used it since ${shown(unusedSince)}.`,
    );
    expect(shownNotice?.textContent).toContain(
      "If a Bot uses it before then, everything stays.",
    );
    // The person's own computer for this Bot: no other computer is named.
    expect(server.reads).toEqual([""]);
  });

  test("says nothing while removal is more than 7 days out", async () => {
    const server = serve(
      retention({ unusedSince: daysFromNow(-2), removesAt: daysFromNow(28) }),
    );
    const view = draw();
    await settled(view, server);
    expect(notice(view)).toBeNull();
    expect(view.queryByText(/will be removed/)).toBeNull();
  });

  test("says nothing where this OpenBot never removes unused computers", async () => {
    const server = serve(
      retention({
        removeUnusedAfterDays: null,
        unusedSince: daysFromNow(-300),
      }),
    );
    const view = draw();
    await settled(view, server);
    expect(notice(view)).toBeNull();
  });

  test("with no computer, names the day its saved copies are deleted, also after an earlier removal", async () => {
    const removesSavedCopiesAt = daysFromNow(6);
    const server = serve(
      retention({ removesSavedCopiesAt, removedAt: daysFromNow(-20) }),
    );
    const view = draw();
    await settled(view, server);

    const shownNotice = view.getByRole("alert", {
      name: `Saved copies of this computer's earlier files will be deleted on ${shown(removesSavedCopiesAt)}.`,
    });
    expect(shownNotice).toBe(notice(view) as HTMLElement);
    expect(shownNotice.getAttribute("data-variant")).toBe("warning");
    expect(shownNotice.textContent).toContain(
      "If a Bot uses the computer before then, they're kept until newer daily copies replace them.",
    );
  });

  test("says when OpenBot removed it, why, and that Bots start on a fresh one", async () => {
    const removedAt = daysFromNow(-3);
    const server = serve(retention({ removedAt }));
    const view = draw();
    await settled(view, server);

    // A status, named by its title (the Alert primitive).
    const shownNotice = view.getByRole("status", {
      name: `On ${shown(removedAt)}, OpenBot removed this computer's files and browser sign-ins.`,
    });
    expect(shownNotice).toBe(notice(view) as HTMLElement);
    expect(shownNotice?.getAttribute("data-variant")).toBe("default");
    expect(shownNotice?.textContent).toContain(
      `On ${shown(removedAt)}, OpenBot removed this computer's files and browser sign-ins.`,
    );
    expect(shownNotice?.textContent).toContain(
      "No Bot had used it for 30 days. Bots on it now start on a fresh computer.",
    );
  });
});
