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
import userEvent from "@testing-library/user-event";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  PERSON,
  QUESTION_ASKED,
  QUESTION_CHOICES,
  QUESTION_ENTRY,
  QUESTION_REQUEST,
  type World,
  writesIn,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

/*
 * A QUESTION ANSWERED IN PLACE ON INBOX, as the design's row opens one: the question said once, the
 * answers it offers as chips, and a box to write your own with Send. No Answer button that opens a
 * dialog, no second copy of the question, and no Later (the dock's alone). A chip or a typed reply is
 * sent as the request's answer, at the version shown, and the row leaves For review.
 *
 * And Inbox's count, from the server's list, on the rail's Inbox (desktop) and the tab bar's
 * (phone): it says how many wait for review, and goes down once one is answered.
 *
 * The app as it ships (its route tree, frames and pages) against inbox-scene.ts, a fake of OpenBot's
 * API at the fetch boundary in the API's own shapes. Desktop 1440 and phone 390.
 */

let world: World;
let asked: Asked[];
let unanswered: string[];
const originalFetch = globalThis.fetch;
const ANSWER = `${PERSON}/requests/${QUESTION_REQUEST}/answer`;
const LONG = { timeout: 10_000 };

type Viewport = { width: number; height: number };
const DESKTOP: Viewport = { width: 1440, height: 900 };
const PHONE: Viewport = { width: 390, height: 844 };
const viewport = (size: Viewport) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: Viewport) => void };
    }
  ).happyDOM.setViewport(size);

/*
 * happy-dom answers a media query list ("a, b") as never matching, where a browser matches it when
 * any of its queries does. The phone layout is such a list ("(max-width: 820px), (max-width: 950px)
 * and (max-height: 500px)"), so each query of a list is asked on its own, as a browser reads it.
 */
let ownMatchMedia: typeof window.matchMedia | undefined;
function readMediaListsAsABrowserDoes() {
  const own = window.matchMedia.bind(window);
  ownMatchMedia = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = own(query);
    const each = query.split(",").map((one) => own(one.trim()));
    if (each.length < 2) return list;
    Object.defineProperty(list, "matches", {
      get: () => each.some((one) => one.matches),
    });
    return list;
  };
}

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
  viewport(DESKTOP);
  if (ownMatchMedia) window.matchMedia = ownMatchMedia;
  ownMatchMedia = undefined;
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

const rowOf = (key: string) =>
  document.querySelector<HTMLElement>(
    `[data-inbox-page] article.inbox-row[data-entry-key="${key}"]`,
  );

/** The question's row, opened in place by its own Answer toggle; the group that opens under it. */
async function openQuestion() {
  const row = await waitFor(() => {
    const found = rowOf(QUESTION_ENTRY);
    if (!found) throw new Error("no question row yet");
    return found;
  }, LONG);
  // Its request is read before it is opened, so it answers the way the dock does.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  const toggle = row.querySelector<HTMLElement>(".inbox-review-toggle");
  if (!toggle) throw new Error("no Answer toggle");
  fireEvent.click(toggle);
  await waitFor(
    () => expect(toggle.getAttribute("aria-expanded")).toBe("true"),
    LONG,
  );
  const group = await waitFor(
    () => within(row).getByRole("group", { name: /·/ }),
    LONG,
  );
  await waitFor(
    () => within(group).getByRole("group", { name: "Suggested replies" }),
    LONG,
  );
  return { row, group };
}

/** How many times the words are said in the element: the question is said once. */
const timesSaid = (element: HTMLElement, words: string) =>
  (element.textContent ?? "").split(words).length - 1;

/** The answers the server took for the question, as sent. */
const answersSent = () =>
  asked
    .filter((one) => one.method === "POST" && one.path === ANSWER)
    .map((one) => JSON.parse(one.body ?? "{}"));

async function answeredAndGone() {
  await waitFor(() => expect(rowOf(QUESTION_ENTRY)).toBeNull(), LONG);
  // Nothing else was written: answering is the one write.
  expect(writesIn(asked)).toEqual([`POST ${ANSWER}`]);
}

/** The rail's Inbox, named with its count as the design names it, and the count it draws. */
const railInbox = () =>
  document.querySelector<HTMLAnchorElement>("nav.bot-rail a#railInbox");

test("a question opens in place with the question once, its chips and a reply box; a chip answers it and the rail's count goes down", async () => {
  viewport(DESKTOP);
  openInbox();
  // The count is the server's: seven wait for review.
  await waitFor(
    () =>
      expect(railInbox()?.getAttribute("aria-label")).toBe(
        "Inbox 7 for review",
      ),
    LONG,
  );
  expect(railInbox()?.querySelector("b")?.textContent).toBe("7");

  const { row, group } = await openQuestion();
  // The question, once: not as a heading and again as a line, nor in a dialog behind a button.
  expect(timesSaid(row, QUESTION_ASKED)).toBe(1);
  expect(group.querySelector('[data-slot="question-asked"]')?.textContent).toBe(
    QUESTION_ASKED,
  );
  // Its own answers as chips, in the server's order.
  const chips = within(
    within(group).getByRole("group", { name: "Suggested replies" }),
  ).getAllByRole("button");
  expect(chips.map((one) => one.textContent)).toEqual(QUESTION_CHOICES);
  // A box to write your own, with Send held until something is written.
  within(group).getByRole("textbox", { name: "Reply to Growth Analyst" });
  expect(
    within(group)
      .getByRole("button", { name: "Send reply" })
      .hasAttribute("disabled"),
  ).toBe(true);
  // No Answer that opens a dialog, and no Later: that is the dock's alone.
  expect(within(group).queryByRole("button", { name: /^Answer/ })).toBeNull();
  expect(within(row).queryByRole("button", { name: /^Later/ })).toBeNull();
  // Dismiss from review stays the row's own.
  within(row).getByRole("button", { name: /^Dismiss from review/ });

  fireEvent.click(chips[1] as HTMLElement);
  await answeredAndGone();
  expect(answersSent()).toEqual([
    { version: 1, response: QUESTION_CHOICES[1] },
  ]);
  await waitFor(
    () =>
      expect(railInbox()?.getAttribute("aria-label")).toBe(
        "Inbox 6 for review",
      ),
    LONG,
  );
  expect(railInbox()?.querySelector("b")?.textContent).toBe("6");
}, 60_000);

test("a Bot's question with bold and a list: the row says it in plain words, and opened it is drawn as the chat draws it", async () => {
  // Word for word as a Bot asked it on a live run, whole as the request's subject and the row's title.
  world.asked = [
    "Which venue should I **book** for the offsite?",
    "",
    "- Lisbon: river view, 40 seats",
    "- Porto: old town, 30 seats",
    "- Madrid: near the airport, 50 seats",
  ].join("\n");
  viewport(DESKTOP);
  openInbox();
  const { row, group } = await openQuestion();
  // The row's title, in one line: its plain words, never the Bot's `**` or "- ".
  expect(row.querySelector(".inbox-row-words > b")?.textContent).toBe(
    "Which venue should I book for the offsite? Lisbon: river view, 40 seats; Porto: old town, 30 seats; Madrid: near the airport, 50 seats",
  );
  // Opened, the question in full: its bold and its list as the chat draws them.
  const asked = group.querySelector<HTMLElement>(
    '[data-slot="question-asked"]',
  );
  expect(asked?.querySelector("strong")?.textContent).toBe("book");
  expect(
    [...(asked?.querySelectorAll("li") ?? [])].map((one) =>
      one.textContent?.trim(),
    ),
  ).toEqual([
    "Lisbon: river view, 40 seats",
    "Porto: old town, 30 seats",
    "Madrid: near the airport, 50 seats",
  ]);
  expect(row.textContent).not.toContain("**");
  expect(row.textContent).not.toContain("- Lisbon");
}, 60_000);

test("a reply typed in the box is sent as the answer, with Send or Enter", async () => {
  viewport(DESKTOP);
  openInbox();
  const { group } = await openQuestion();
  const box = within(group).getByRole("textbox", {
    name: "Reply to Growth Analyst",
  });
  const user = userEvent.setup({ document });
  await user.type(box, "  Both, please  ");
  const send = within(group).getByRole("button", { name: "Send reply" });
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  fireEvent.click(send);
  await answeredAndGone();
  expect(answersSent()).toEqual([{ version: 1, response: "Both, please" }]);
}, 60_000);

test("on a phone, the question opens in place the same way, said once, and the tab bar's count goes down", async () => {
  viewport(PHONE);
  readMediaListsAsABrowserDoes();
  openInbox();
  const inboxTab = () =>
    document.querySelector<HTMLElement>('[data-phone-tab="inbox"]');
  const saidOf = (tab: HTMLElement | null) =>
    document.getElementById(tab?.getAttribute("aria-describedby") ?? "")
      ?.textContent;
  await waitFor(() => expect(saidOf(inboxTab())).toBe("7 for review"), LONG);

  const { row, group } = await openQuestion();
  expect(timesSaid(row, QUESTION_ASKED)).toBe(1);
  // The title once too: the row's own line, never again under it.
  expect(timesSaid(row, "Signups after the pricing launch")).toBe(1);
  within(group).getByRole("textbox", { name: "Reply to Growth Analyst" });
  expect(within(row).queryByRole("button", { name: /^Later/ })).toBeNull();

  const box = within(group).getByRole("textbox", {
    name: "Reply to Growth Analyst",
  });
  const user = userEvent.setup({ document });
  await user.type(box, "By channel, weekly{Enter}");
  await answeredAndGone();
  expect(answersSent()).toEqual([
    { version: 1, response: "By channel, weekly" },
  ]);
  await waitFor(() => expect(saidOf(inboxTab())).toBe("6 for review"), LONG);
}, 60_000);
