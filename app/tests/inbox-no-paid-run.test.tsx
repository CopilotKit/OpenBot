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
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { forgetFollowedLooks } from "@/components/proactivity/look-answer";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { planKeys } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  CHIEF,
  FINDING_ENTRY,
  FINDING_ID,
  inboxReadsUnanswered,
  ORGANIZATION,
  RESULT_ENTRY,
  RESULT_TEXT,
  type World,
  writesIn,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

/*
 * OPENING INBOX NEVER STARTS A RUN THE PERSON PAYS FOR.
 *
 * The old Chief of Staff page started its first look, a real model run, the moment it opened for a
 * person whose Chief of Staff had never looked (setUpChiefOfStaff). Inbox takes its place in the new
 * design, and only the person's own press starts anything. So: the app as it ships (its generated
 * route tree, its sign-in gate, frames and pages) against a fake of OpenBot's API at the fetch
 * boundary (inbox-scene.ts), in the world where the old page would have started that look. Opening
 * Inbox, every tab, a finding's page, a row by its address, a review opened and Back must send
 * nothing but reads: no setUpChiefOfStaff, runCheckIn, startCheckInItem, workOnCheckInItem,
 * runRoutine, runGoal, nor any other write.
 *
 * And the one press that does start a run, Work on it on a finding, is held at the card check
 * (stopIfNeedsCard) when the free trial is used up and no card is on file: its dialog opens and
 * nothing is sent.
 */

let world: World;
let asked: Asked[];
let unanswered: string[];

const originalFetch = globalThis.fetch;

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
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** The page region, once drawn. */
const region = () =>
  waitFor(
    () => {
      const found = document.querySelector<HTMLElement>("[data-inbox-page]");
      if (!found) throw new Error("no Inbox yet");
      return found;
    },
    { timeout: 10_000 },
  );

/** One row of the list, by its Tasks-list entry id, once drawn. */
const row = (key: string) =>
  waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(
        `[data-inbox-page] article.inbox-row[data-entry-key="${key}"]`,
      );
      if (!found) throw new Error(`no row ${key} yet`);
      return found;
    },
    { timeout: 10_000 },
  );

/** Every read the app started has come back, and what came of it is drawn. */
async function settled() {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), {
    timeout: 10_000,
  });
  await settleReactWork();
}

test("opening Inbox, every tab, a finding, a row by its address, a review and Back only read", async () => {
  const { router } = openApp("/inbox");
  await region();
  await row(FINDING_ENTRY);
  await settled();

  // Every tab, each pressed in turn.
  // Found again each time: pressing one changes the page's address, and the tabs are drawn anew.
  const tabs = () =>
    within(
      within(
        document.querySelector("[data-inbox-page]") as HTMLElement,
      ).getByRole("group", { name: "Inbox status" }),
    ).getAllByRole("button");
  expect(tabs()).toHaveLength(3);
  for (const at of [1, 2, 0]) {
    fireEvent.click(tabs()[at] as HTMLElement);
    await waitFor(
      () => expect(tabs()[at]?.getAttribute("aria-pressed")).toBe("true"),
      { timeout: 10_000 },
    );
    await settled();
  }

  // The finding's page, from its row, and Back.
  const finding = await row(FINDING_ENTRY);
  fireEvent.click(finding.querySelector(".inbox-row-main") as HTMLElement);
  const LONG = { timeout: 10_000 };
  await waitFor(
    () =>
      expect(router.state.location.pathname).toBe(
        `/inbox/findings/${FINDING_ID}`,
      ),
    LONG,
  );
  await waitFor(
    () =>
      expect(
        document.querySelector("[data-inbox-page] .inbox-finding"),
      ).not.toBeNull(),
    LONG,
  );
  await settled();
  act(() => router.history.back());
  await waitFor(
    () => expect(router.state.location.pathname).toBe("/inbox"),
    LONG,
  );
  await settled();

  // A row by its address opens in place; its review closed and opened again by pressing; Back.
  const toggle = () =>
    document.querySelector<HTMLElement>(
      '[data-inbox-page] article.inbox-row[data-entry-key="task:targets"] .inbox-review-toggle',
    );
  await act(() =>
    router.navigate({
      to: "/inbox",
      search: { entry: "task:targets" },
    } as never),
  );
  await row("task:targets");
  const expanded = (state: "true" | "false") =>
    waitFor(
      () => expect(toggle()?.getAttribute("aria-expanded")).toBe(state),
      LONG,
    );
  await expanded("true");
  await settled();
  fireEvent.click(toggle() as HTMLElement);
  await expanded("false");
  fireEvent.click(toggle() as HTMLElement);
  await expanded("true");
  await settled();
  act(() => router.history.back());
  await settled();

  expect(asked.some((one) => one.path.endsWith("/task-list"))).toBe(true);
  expect(writesIn(asked)).toEqual([]);
  expect(inboxReadsUnanswered(unanswered)).toEqual([]);
}, 60_000);

test("the old Chief of Staff addresses land on Inbox and start nothing either", async () => {
  for (const [from, to] of [
    ["/chief-of-staff", "/inbox"],
    ["/chief-of-staff/tasks", "/inbox"],
    [`/items/${FINDING_ID}`, `/inbox/findings/${FINDING_ID}`],
  ] as const) {
    const { router } = openApp(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(to), {
      timeout: 10_000,
    });
    await region();
    await settled();
    cleanup();
    queryClient.clear();
  }
  expect(writesIn(asked)).toEqual([]);
}, 60_000);

const RUN_CHECK = `POST ${ORGANIZATION}/check-ins/chk_cos/run (runCheckIn: starts a paid run)`;

/** The Inbox's own control, by its accessible name, once drawn. */
const control = async (name: string) =>
  within(await region()).getByRole("button", { name });

test("Check now starts the check across Bots on its press alone, and says why when it can't", async () => {
  // Off for the person, then paused: a dialog says so, with the setting, and nothing is sent.
  for (const [checks, title, link, to] of [
    [
      "off",
      "Proactive checks",
      "Notification settings",
      "/settings/notifications",
    ],
    [
      "paused",
      "Checks paused",
      "Checks across Bots",
      "/settings/notifications/checks",
    ],
  ] as const) {
    world.checks = checks;
    openApp("/inbox");
    await row(FINDING_ENTRY);
    await settled();
    fireEvent.click(await control("Check now"));
    const told = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!found) throw new Error("no dialog yet");
      return found;
    });
    within(told).getByRole("heading", { name: title });
    expect(
      within(told).getByRole("button", { name: link }).getAttribute("href"),
    ).toBe(to);
    await settled();
    expect(writesIn(asked)).toEqual([]);
    cleanup();
    queryClient.clear();
  }

  // On: opening only reads the checks, and the press sends the one check, once. The rail reads which
  // Bot runs them, to leave it out; the server answers that read without making anything.
  world.checks = "on";
  asked.length = 0;
  openApp("/inbox");
  await row(FINDING_ENTRY);
  await settled();
  expect(
    asked.filter((one) => one.path === CHIEF && one.method !== "GET"),
  ).toEqual([]);
  expect(writesIn(asked)).toEqual([]);
  fireEvent.click(await control("Check now"));
  await waitFor(() => expect(writesIn(asked)).toEqual([RUN_CHECK]), {
    timeout: 10_000,
  });
  // It reads as working until that check ends.
  await waitFor(() =>
    expect(
      document
        .querySelector("[data-inbox-page] [data-check-now]")
        ?.hasAttribute("data-checking"),
    ).toBe(true),
  );
  fireEvent.click(await control("Check now"));
  await settled();
  expect(writesIn(asked)).toEqual([RUN_CHECK]);
  forgetFollowedLooks();
}, 60_000);

/*
 * All routines opens Routines for all Bots in the side panel over Inbox, as every link inside the app
 * to `/routines` does in the new design (components/bot-settings/bots-address.tsx): the person stays
 * on Inbox, its address naming the panel, and opening it starts no run either.
 */
test("the Inbox's options open All routines and Notifications", async () => {
  const { router } = openApp("/inbox");
  await row(FINDING_ENTRY);
  await settled();
  fireEvent.click(await control("Inbox options"));
  const menu = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="menu"]');
    if (!found) throw new Error("no menu yet");
    return found;
  });
  const items = within(menu).getAllByRole("menuitem");
  expect(items.map((one) => one.textContent?.trim())).toEqual([
    "All routines",
    "Notifications",
  ]);
  expect(
    within(menu)
      .getByRole("menuitem", { name: "Notifications" })
      .getAttribute("href"),
  ).toBe("/settings/notifications");
  fireEvent.click(within(menu).getByRole("menuitem", { name: "All routines" }));
  // The new frame opens Routines beside Inbox or in a sheet at this test's narrow width.
  await waitFor(
    () =>
      expect(router.state.location.search).toHaveProperty("panel", "routines"),
    { timeout: 10_000 },
  );
  expect(router.state.location.pathname).toBe("/inbox");
  await waitFor(
    () =>
      expect(
        document.querySelector('#side-panel[data-panel="routines"]'),
      ).not.toBeNull(),
    { timeout: 10_000 },
  );
  await settled();
  expect(document.querySelector("[data-inbox-page]")).not.toBeNull();
  expect(writesIn(asked)).toEqual([]);
}, 60_000);

test("Copy puts a finished result's words on the clipboard, and a task without one has no Copy", async () => {
  const clipboard: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        clipboard.push(text);
      },
    },
  });
  world.scene = "result";
  openApp(`/inbox?entry=${RESULT_ENTRY}`);
  const result = await row(RESULT_ENTRY);
  const copy = await waitFor(() =>
    within(result).getByRole("button", { name: "Copy document" }),
  );
  fireEvent.click(copy);
  await waitFor(() => expect(copy.textContent).toContain("Copied"));
  expect(clipboard).toEqual([RESULT_TEXT]);
  // Copying changes nothing: still for review until Mark done.
  await settled();
  expect(writesIn(asked)).toEqual([]);
  // A task the server sent no result for: no Copy.
  const targets = await row("task:targets");
  fireEvent.click(targets.querySelector(".inbox-review-toggle") as HTMLElement);
  await waitFor(() =>
    within(targets).getByRole("button", { name: "Mark done" }),
  );
  expect(within(targets).queryByRole("button", { name: /^Copy/ })).toBeNull();
}, 60_000);

test("a Bot the person can no longer use is named on For review, with the server's reason, and nowhere else", async () => {
  // As the old Tasks list did (UnavailableBots): the server leaves the Bot's items out and names it.
  world.unavailable = [
    {
      botId: "bot_gone",
      botName: "Research Bot",
      ownerName: "Ana Ruiz",
      reason: "unshared",
      sentence:
        "Ana Ruiz stopped sharing it with you. Ask Ana Ruiz to share it again.",
      items: 2,
    },
  ];
  const { router } = openApp("/inbox");
  await row(FINDING_ENTRY);
  await settled();
  const page = await region();
  const lost = within(page).getByRole("list", {
    name: "Bots you can no longer use",
  });
  const lines = within(lost).getAllByRole("listitem");
  expect(lines).toHaveLength(1);
  expect(lines[0]?.getAttribute("data-reason")).toBe("unshared");
  // The words are what's under test here: which Bot, how many items, and the server's sentence.
  expect(lines[0]?.textContent).toBe(
    "2 items from Research Bot are off your list Ana Ruiz stopped sharing it with you. Ask Ana Ruiz to share it again.",
  );

  // In progress and Done today don't repeat it.
  const inProgress = within(
    within(page).getByRole("group", { name: "Inbox status" }),
  ).getAllByRole("button")[1] as HTMLElement;
  fireEvent.click(inProgress);
  await waitFor(
    () =>
      expect((router.state.location.search as { tab?: string }).tab).toBe(
        "progress",
      ),
    { timeout: 10_000 },
  );
  await settled();
  expect(
    within(
      document.querySelector("[data-inbox-page]") as HTMLElement,
    ).queryByRole("list", { name: "Bots you can no longer use" }),
  ).toBeNull();
  expect(writesIn(asked)).toEqual([]);
}, 60_000);

test("Work on it, with the free trial used up and no card on file, stops at the card and sends nothing", async () => {
  world.usedUp = true;
  const { router } = openApp(`/inbox/findings/${FINDING_ID}`);
  const page = await region();
  // The plan as the app read it, before anybody presses anything.
  await waitFor(() =>
    expect(queryClient.getQueryData(planKeys.current())).toBeTruthy(),
  );
  await settled();
  // The app says the trial is used up as it opens; the person puts that away first.
  const told = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!found) throw new Error("no dialog yet");
    return found;
  });
  fireEvent.click(within(told).getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).toBeNull(),
  );
  fireEvent.click(within(page).getByRole("button", { name: "Work on it" }));
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).not.toBeNull(),
  );
  await settled();
  expect(writesIn(asked)).toEqual([]);
  expect(router.state.location.pathname).toBe(`/inbox/findings/${FINDING_ID}`);
}, 60_000);
