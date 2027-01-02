import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  ORGANIZATION,
  ROUTINE_SKIPPED,
  ROUTINE_WAITING_ENTRY,
  type World,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

/*
 * A ROUTINE'S RUN THAT WAITS ON THE PERSON SAYS ON INBOX HOW MANY OF ITS TIMES IT SKIPPED, as its
 * Routines row does: the approval its run waits on reads "… · 3 runs skipped", from the routine's
 * `waiting` (listRoutines). Every other row reads as before, and with no routine waiting every row
 * reads as it was.
 *
 * The app as it ships (its route tree, frames and pages) against inbox-scene.ts, a fake of OpenBot's
 * API at the fetch boundary in the API's own shapes.
 */

let world: World;
let asked: Asked[];
let unanswered: string[];
const originalFetch = globalThis.fetch;
const LONG = { timeout: 10_000 };

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  world = { scene: "inbox", usedUp: false, redesign: true };
  asked = [];
  unanswered = [];
  queryClient.clear();
  hideCardNeeded();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      answerServer(world, input, init, { asked, unanswered }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  hideCardNeeded();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function openInbox() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/inbox"] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const rows = () => [
  ...document.querySelectorAll<HTMLElement>(
    "[data-inbox-page] article.inbox-row",
  ),
];
const rowOf = (key: string) =>
  rows().find((row) => row.dataset.entryKey === key) ?? null;
/** The row's second line: "Bot · when", and what else it says. */
const metaOf = (row: HTMLElement) =>
  row.querySelector(".inbox-row-words em")?.textContent ?? "";

const routinesRead = () =>
  asked.some(
    (one) => one.method === "GET" && one.path === `${ORGANIZATION}/routines`,
  );

test("the approval a routine's run waits on says how many of the routine's times were skipped, and no other row does", async () => {
  world.routines = true;
  openInbox();
  const row = await waitFor(() => {
    const found = rowOf(ROUTINE_WAITING_ENTRY);
    if (!found?.hasAttribute("data-routine-skipped"))
      throw new Error("the routine's skipped times aren't on its row yet");
    return found;
  }, LONG);
  expect(row.dataset.routineSkipped).toBe(String(ROUTINE_SKIPPED));
  expect(metaOf(row)).toEndWith(` · ${ROUTINE_SKIPPED} runs skipped`);
  // Every other row says nothing of it.
  const others = rows().filter((one) => one !== row);
  expect(others.length).toBeGreaterThan(3);
  for (const other of others) {
    expect(other.hasAttribute("data-routine-skipped")).toBe(false);
    expect(metaOf(other)).not.toContain("skipped");
  }
});

test("with no routine waiting, every row reads as it was", async () => {
  openInbox();
  await waitFor(() => {
    if (!rowOf(ROUTINE_WAITING_ENTRY)) throw new Error("no rows yet");
    if (!routinesRead()) throw new Error("routines not asked yet");
  }, LONG);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  for (const row of rows()) {
    expect(row.hasAttribute("data-routine-skipped")).toBe(false);
    expect(metaOf(row)).not.toContain("skipped");
  }
});
