import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ComputerPanelButton } from "@/components/computer/redesign-computer";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { ComputerStatus } from "@/lib/api/generated/model";
import { reportComputerActivity } from "@/lib/copilot/computer-activity";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { applyHint, parseDataChanged } from "@/lib/live/apply-hints";
import { noteKindsSent } from "@/lib/live/hinted";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * THE COMPUTER BUTTON'S "IN USE" DOT ENDS WHEN THE RUN ENDS. The dot beside the conversation heading's Computer
 * button reads the computer's status, the same read the computer panel names its state from, and the server's
 * `computers` hint at a run's end clears it:
 *
 * - a run this browser drives: its call lights the dot at once, and Stop clears it on the server's word, with no
 *   timer to run out (it used to stay on ten seconds after Stop, its own timer's);
 * - a run this browser isn't making (a job, a routine, another tab): the server's hint at the run's first step
 *   lights the dot with the panel closed (it never lit), and its hint at the end clears it;
 * - a Bot between steps: a hint that finds the computer still in use keeps the dot.
 *
 * Opening the chat reads nothing for the dot: the status is read only after a hint or the Bot's own call, so a cold
 * load sends no more requests than without it (cold-load-requests.test.tsx holds the count).
 *
 * The stand-in answers `getComputer` with a `ComputerStatus` as the server does, its activity as the run stands.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = SocketDouble.OPEN;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {
    this.readyState = SocketDouble.CLOSED;
  }
}

/** The computer's status as the server answers it, for a run that is taking steps on it or none. */
const statusOf = (activity: "working" | "idle") =>
  ({
    botId: "ops",
    state: "ready",
    activity: {
      state: activity,
      since: activity === "idle" ? null : "2027-01-02T00:00:00.000Z",
      conversation: null,
    },
  }) satisfies ComputerStatus;

/** What the server says the computer is doing now. */
let activity: "working" | "idle" = "idle";
/** How many times the app read the computer's status. */
let statusReads = 0;

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    const method = init?.method ?? "GET";
    if (path === ME_PATH)
      return meResponse({ user: { id: "ada", name: "Ada" } });
    if (method === "GET" && path.endsWith("/computers/ops")) {
      statusReads += 1;
      return Response.json(statusOf(activity));
    }
    if (path.includes("/control"))
      return Response.json({
        holder: "bot",
        requested: false,
        since: "2027-01-02T00:00:00.000Z",
        transitioning: false,
        resumeSnapshotRequired: false,
        recoveryRequired: false,
      });
    return Response.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  activity = "idle";
  statusReads = 0;
  noteKindsSent([]);
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/** The conversation heading's Computer button, in the new design's frame, on a server that sends `computers` hints. */
async function drawButton() {
  noteKindsSent(["computers"]);
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    botComputers: true,
  } satisfies DeploymentCapabilities);
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <ComputerPanelButton botId="ops" name="Operations" />
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await panelViewsLoaded();
  return view;
}

/** The server's word that the Bot's computer changed, as the conversation events socket carries it. */
function computersHint() {
  const hint = parseDataChanged(
    JSON.stringify({
      changed: ["computers"],
      botId: "ops",
      organizationId: currentOrganizationId(),
    }),
    currentOrganizationId(),
  );
  if (!hint) throw new Error("The computers hint didn't parse.");
  act(() => applyHint(queryClient, hint));
}

const IN_USE = { name: "In use" } as const;

test("a run this browser drives: its call lights the dot, and Stop clears it on the server's hint, with no timer", async () => {
  const view = await drawButton();
  await settleReactWork();
  // Opening the chat reads nothing for the dot: no status read until the server hints or the Bot reaches it.
  expect(statusReads).toBe(0);
  expect(view.queryByRole("img", IN_USE)).toBeNull();

  // The Bot reaches its computer from this browser: the dot shows at once.
  activity = "working";
  act(() => {
    reportComputerActivity("ops");
  });
  await view.findByRole("img", IN_USE);

  // The person presses Stop: the server writes the run's end and says the computer changed.
  activity = "idle";
  const before = statusReads;
  computersHint();
  await waitFor(() => expect(statusReads).toBeGreaterThan(before));
  await waitFor(() => expect(view.queryByRole("img", IN_USE)).toBeNull());
});

test("a run this browser isn't making: the dot shows at the run's first step, with the panel closed, and clears at its end", async () => {
  const view = await drawButton();
  await settleReactWork();
  expect(statusReads).toBe(0);
  expect(view.queryByRole("img", IN_USE)).toBeNull();

  // A job's run takes its first step on the computer: the server says the computer changed.
  activity = "working";
  computersHint();
  await view.findByRole("img", IN_USE);

  activity = "idle";
  computersHint();
  await waitFor(() => expect(view.queryByRole("img", IN_USE)).toBeNull());
});

test("a Bot between steps: a hint that finds the computer still in use keeps the dot", async () => {
  activity = "working";
  const view = await drawButton();
  computersHint();
  await view.findByRole("img", IN_USE);

  const before = statusReads;
  computersHint();
  await waitFor(() => expect(statusReads).toBeGreaterThan(before));
  await settleReactWork();
  expect(view.getByRole("img", IN_USE)).toBeTruthy();
});
