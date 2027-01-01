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
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  BROKEN_TASK,
  DISMISSED_FINDING,
  STALLED_HANDOFF,
  STOPPED_TASK,
  TASK_LIST,
  type World,
  writesIn,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

/*
 * WHAT CAME BEFORE, AND THE WAYS ON FROM A ROW, on the Inbox as it ships (its route tree, frames and
 * pages) against the Inbox's fake of OpenBot's API at the fetch boundary (inbox-scene.ts):
 *
 * - Under Done today, Done before today and Dismissed each open on their title and read the history a
 *   page at a time (listTaskListHistory, the second page by the cursor the first handed back); a
 *   dismissed one's Bring back to review sends restoreTaskListEntry and it stands For review again.
 * - A task marked done takes Reopen, today's or an earlier day's (reopenTask), and stands For review.
 * - A task that stopped short carries on as the task itself says: Continue for one the person stopped
 *   (retryTask), nothing for one the server says can't run again; Mark done either way.
 * - A hand-off between Bots that stalled with no conversation opens the Activity of the Bot it came from.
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

function openApp(at: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

const page = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>("main[data-inbox-page]");
    if (!found) throw new Error("no Inbox yet");
    return found;
  }, LONG);

/** A row, by its entry's id, within `root` (the page, or one part of the history). */
const row = (key: string, root?: () => HTMLElement | null) =>
  waitFor(() => {
    const found = (root?.() ?? document).querySelector<HTMLElement>(
      `article.inbox-row[data-entry-key="${key}"]`,
    );
    if (!found) throw new Error(`no row ${key} yet`);
    return found;
  }, LONG);

/** What a query found, or a throw for waitFor to try again. */
function found(element: Element | null | undefined): HTMLElement {
  if (!element) throw new Error("not drawn yet");
  return element as HTMLElement;
}

/** One part of the history, by its view. */
const part = (view: "done" | "dismissed") => () =>
  document.querySelector<HTMLElement>(`section[data-history="${view}"]`);

/** The history's reads, by view and cursor. */
const historyReads = () =>
  asked
    .filter((one) => one.path === `${TASK_LIST}/history`)
    .map((one) => {
      const search = new URLSearchParams(one.search);
      return `${search.get("view")} ${search.get("cursor") ?? "first"}`;
    });

/** The reads of what was done before today. */
const doneReads = () => historyReads().filter((one) => one.startsWith("done "));

async function settled() {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  await settleReactWork();
}

test("Done before today and Dismissed read a page at a time, and Bring back to review puts one back for review", async () => {
  const router = openApp("/inbox?tab=done");
  await page();
  await settled();
  // Nothing done before today is read until its part is opened. (What is dismissed has one more
  // reader: the subthread list reads its newest page for Restore to review.)
  expect(doneReads()).toEqual([]);

  // Done before today: the first page, less today's (the tab itself), then the next by its cursor.
  const doneToggle = await waitFor(
    () =>
      within(part("done")() as HTMLElement).getByRole("button", {
        expanded: false,
      }),
    LONG,
  );
  fireEvent.click(doneToggle);
  await waitFor(
    () =>
      expect(
        (router.state.location.search as { history?: string }).history,
      ).toBe("done"),
    LONG,
  );
  await row("task:deck", part("done"));
  expect(
    part("done")()?.querySelector('[data-entry-key="task:offsite"]'),
  ).toBeNull();
  expect(
    part("done")()?.querySelector('[data-entry-key="task:audit"]'),
  ).toBeNull();
  const more = await waitFor(
    () => found(part("done")()?.querySelector(".inbox-history-more")),
    LONG,
  );
  fireEvent.click(more);
  await row("task:audit", part("done"));
  await row("task:survey", part("done"));
  await settled();
  expect(doneReads()).toEqual(["done first", "done 2"]);
  // The last page: no Load more.
  expect(part("done")()?.querySelector(".inbox-history-more")).toBeNull();

  // Dismissed: its own read; its rows bring back, and nothing is sent until one is pressed.
  fireEvent.click(
    within(part("dismissed")() as HTMLElement).getByRole("button", {
      expanded: false,
    }),
  );
  const dismissed = await row(DISMISSED_FINDING, part("dismissed"));
  expect(writesIn(asked)).toEqual([]);
  fireEvent.click(
    dismissed.querySelector("[data-restore]") as HTMLButtonElement,
  );
  await waitFor(
    () =>
      expect(writesIn(asked)).toEqual([
        `POST ${TASK_LIST}/${encodeURIComponent(DISMISSED_FINDING)}/restore`,
      ]),
    LONG,
  );
  // It leaves Dismissed and stands For review again.
  await waitFor(
    () =>
      expect(
        part("dismissed")()?.querySelector(
          `[data-entry-key="${DISMISSED_FINDING}"]`,
        ),
      ).toBeNull(),
    LONG,
  );
  await router.navigate({ to: "/inbox" });
  await row(DISMISSED_FINDING);
  expect(
    document
      .querySelector(`article[data-entry-key="${DISMISSED_FINDING}"]`)
      ?.getAttribute("data-state"),
  ).toBe("needs_you");
}, 60_000);

test("a task marked done, today or on an earlier day, takes Reopen and stands for review again", async () => {
  const router = openApp("/inbox?tab=done&history=done");
  const today = await row("task:offsite");
  const earlier = await row("task:deck", part("done"));
  expect(earlier.querySelector('[data-act="reopen"]')).not.toBeNull();
  await settled();
  fireEvent.click(today.querySelector('[data-act="reopen"]') as HTMLElement);
  await waitFor(
    () =>
      expect(writesIn(asked)).toEqual([
        "POST /api/v2/organizations/default/tasks/offsite/reopen",
      ]),
    LONG,
  );
  await router.navigate({ to: "/inbox" });
  await waitFor(
    () =>
      expect(
        document
          .querySelector('article[data-entry-key="task:offsite"]')
          ?.getAttribute("data-state"),
      ).toBe("needs_you"),
    LONG,
  );
}, 60_000);

test("a task stopped short carries on as the task says, and a stalled hand-off opens its Bot's Activity", async () => {
  world.more = true;
  openApp("/inbox");
  // The hand-off with no conversation: its title and its Open go to the Activity of the Bot it came from.
  const handoff = await row(STALLED_HANDOFF);
  const opens = handoff.querySelectorAll('a[data-opens="activity"]');
  expect(opens).toHaveLength(2);
  for (const one of opens)
    expect(one.getAttribute("href")).toBe("/bots/operations/activity");

  // One the person stopped: Continue runs it again (retryTask), once pressed.
  const stopped = await row(STOPPED_TASK);
  fireEvent.click(stopped.querySelector(".inbox-review-toggle") as HTMLElement);
  const carry = await waitFor(
    () => found(stopped.querySelector('[data-carry-on="continue"]')),
    LONG,
  );
  expect(
    within(stopped).getByRole("button", { name: "Mark done" }),
  ).toBeTruthy();
  await settled();
  expect(writesIn(asked)).toEqual([]);
  fireEvent.click(carry);
  await waitFor(
    () =>
      expect(writesIn(asked)).toEqual([
        "POST /api/v2/organizations/default/tasks/halted/retry",
      ]),
    LONG,
  );

  // One the server says can't run again: Mark done, and no way to run it again.
  const broken = await row(BROKEN_TASK);
  fireEvent.click(broken.querySelector(".inbox-review-toggle") as HTMLElement);
  await waitFor(
    () => within(broken).getByRole("button", { name: "Mark done" }),
    LONG,
  );
  await settled();
  expect(broken.querySelector("[data-carry-on]")).toBeNull();
}, 60_000);
