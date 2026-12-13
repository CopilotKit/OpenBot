import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SkillAgents } from "@/components/skills/skill-agents";
import { queryClient } from "@/query-client";
import { answerBotsList, BOTS_PATH, botPath } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Which of your own Bots offer a skill you wrote, on the skill's page: one toggle per Bot, filled
 * where it carries the skill. Only your own Bots are offered. The ones that carry it are read by id
 * and always shown; the rest of your own come a page at a time, by name, with a search once there is
 * more than one page. The whole list of Bots is never read.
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
  queryClient.clear();
});

type Listed = {
  id: string;
  name: string;
  avatarSeed: string;
  mine: boolean;
  pinned?: boolean;
};

const own = (n: number): Listed => {
  const id = String(n).padStart(3, "0");
  return { id: `own-${id}`, name: `Own ${id}`, avatarSeed: id, mine: true };
};

/**
 * A person with 60 Bots of their own and 120 shared with them. Atlas is theirs and pinned; Zephyr is
 * theirs, carries the skill, and is last by name, so on no first page.
 */
const MANY: Listed[] = [
  ...Array.from({ length: 120 }, (_, index) => ({
    id: `shared-${index}`,
    name: `Shared ${String(index).padStart(3, "0")}`,
    avatarSeed: `s${index}`,
    mine: false,
  })),
  ...Array.from({ length: 60 }, (_, index) => own(index + 1)),
  { id: "atlas", name: "Atlas", avatarSeed: "atlas", mine: true, pinned: true },
  { id: "zephyr", name: "Zephyr", avatarSeed: "zephyr", mine: true },
];

function serving(bots: Listed[]) {
  const requests: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.invalid");
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url.pathname}${url.search}`);
    if (
      url.pathname.startsWith(`${BOTS_PATH}/`) &&
      url.pathname.includes("/grants/")
    )
      return method === "PUT"
        ? Response.json({ kind: "skill", ref: "weekly-report" })
        : new Response(null, { status: 204 });
    return (
      answerBotsList(input, init, { visible: bots, pageSize: 50 }) ??
      Response.json({ error: "not served" }, { status: 404 })
    );
  }) as unknown as typeof fetch;
  return requests;
}

function draw(grantedTo: string[]) {
  return render(
    <QueryClientProvider client={queryClient}>
      <SkillAgents grantedTo={grantedTo} slug="weekly-report" />
    </QueryClientProvider>,
  );
}

/** The toggles drawn: one per Bot, `aria-pressed` saying whether it carries the skill. */
const toggles = (view: ReturnType<typeof draw>) =>
  view
    .queryAllByRole("button")
    .filter((button) => button.hasAttribute("aria-pressed"));

/** Whether a request read a page of the Bots list past the first, without searching. */
const readsPastFirstPage = (request: string) => {
  const [method, address = ""] = request.split(" ");
  const url = new URL(address, "http://openbot.invalid");
  return (
    method === "GET" &&
    url.pathname === BOTS_PATH &&
    url.searchParams.has("cursor") &&
    !url.searchParams.has("search")
  );
};

test("with dozens of own Bots it shows a page of them, the ones carrying the skill always, and never a Bot that isn't yours", async () => {
  const requests = serving(MANY);
  const view = draw(["zephyr"]);
  // Zephyr carries it: shown and on, first, though it is past every first page.
  const zephyr = await view.findByRole("button", { name: "Zephyr" });
  expect(zephyr.getAttribute("aria-pressed")).toBe("true");
  await view.findByRole("button", { name: "Atlas" });
  expect(toggles(view).length).toBeLessThanOrEqual(22);
  expect(toggles(view)[0]?.textContent).toBe("Zephyr");
  expect(view.queryByRole("button", { name: /^Shared / })).toBeNull();

  // The next page only when asked for.
  const before = toggles(view).length;
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(toggles(view).length).toBeGreaterThan(before));
  expect(view.queryByRole("button", { name: /^Shared / })).toBeNull();

  // Only your own sections and Bots by id: never the whole list, and no page of it past the first.
  expect(
    requests.filter(
      (request) => readsPastFirstPage(request) && !request.includes("group="),
    ),
  ).toEqual([]);
  expect(
    requests.filter(
      (request) =>
        request.startsWith(`GET ${BOTS_PATH}?`) &&
        !request.includes("group=") &&
        !request.includes("ids="),
    ),
  ).toEqual([]);
});

test("a search finds one of your Bots past the first page, and pressing it puts the skill on it", async () => {
  const requests = serving(MANY);
  const view = draw(["zephyr"]);
  const person = userEvent.setup({ document });
  const box = await view.findByRole("searchbox", { name: "Search your Bots" });
  await person.type(box, "own 055");
  const found = await view.findByRole(
    "button",
    { name: "Own 055" },
    { timeout: 2000 },
  );
  expect(
    requests.some(
      (request) =>
        request.startsWith(`GET ${BOTS_PATH}?`) && request.includes("search="),
    ),
  ).toBe(true);
  // What carries it stays on screen while searching.
  expect(view.getByRole("button", { name: "Zephyr" })).toBeTruthy();
  await person.click(found);
  await waitFor(() =>
    expect(requests).toContain(
      `PUT ${botPath("own-055")}/grants/${encodeURIComponent("skill:weekly-report")}`,
    ),
  );
  // Pressed, it stays where it is, though the search would no longer list it as the rest.
  expect(view.getByRole("button", { name: "Own 055" })).toBeTruthy();
});

test("with no Bot of your own it says so", async () => {
  serving([{ id: "shared-1", name: "Shared", avatarSeed: "s", mine: false }]);
  const view = draw([]);
  expect(
    await view.findByText("You don't have a Bot of your own yet."),
  ).toBeTruthy();
  expect(within(view.container).queryByRole("button")).toBeNull();
});
