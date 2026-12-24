import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HandoffPanel } from "@/components/agents/handoff-panel";
import type { BotHandoff } from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import {
  answerBotsList,
  BOTS_PATH,
  botOperationPath,
  botPath,
  handoffResponse,
} from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Which Bots one Bot may hand work to, on its page: read from the Bot's handoff at its address in
 * the API, which answers the object itself. Each Bot it may ask is a row with a switch, read by id;
 * another Bot to allow is found by typing, the server searching every Bot the person can reach.
 * The whole list of Bots is never read, however many there are.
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
  title: string;
  avatarSeed: string;
  hidden?: boolean;
};

const ROSTER: Listed[] = [
  { id: "planner", name: "Planner", title: "Plans", avatarSeed: "p" },
  { id: "research", name: "Research", title: "Reads", avatarSeed: "r" },
  { id: "writer", name: "Writer", title: "Writes", avatarSeed: "w" },
];

/**
 * A person who can reach 240 Bots, as the server pages them (50 at most to a page). Zephyr is the
 * last made and the last by name, so it is on no first page.
 */
const MANY: Listed[] = [
  ...ROSTER,
  ...Array.from({ length: 236 }, (_, index) => {
    const n = String(index + 1).padStart(3, "0");
    return {
      id: `bot-${n}`,
      name: `Helper ${n}`,
      title: "Helps",
      avatarSeed: n,
    };
  }),
  { id: "zephyr", name: "Zephyr", title: "Forecasts", avatarSeed: "z" },
];

/** Whether a request read a page of the Bots list past the first without searching or naming ids. */
const readsOnPastFirstPage = (request: string) => {
  const [method, address = ""] = request.split(" ");
  const url = new URL(address, "http://openbot.invalid");
  return (
    method === "GET" &&
    url.pathname === BOTS_PATH &&
    url.searchParams.has("cursor") &&
    !url.searchParams.has("search") &&
    !url.searchParams.has("ids")
  );
};

function serving(
  handoff: Partial<BotHandoff>,
  bots: { visible: Listed[]; hidden?: Listed[] } = { visible: ROSTER },
) {
  const requests: string[] = [];
  const reachable = [...(handoff.reachable ?? [])];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.invalid");
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url.pathname}${url.search}`);
    if (url.pathname === botOperationPath("planner", "handoff"))
      return handoffResponse({ ...handoff, reachable: [...reachable] });
    const grants = `${botPath("planner")}/grants/`;
    if (url.pathname.startsWith(grants)) {
      const ref = decodeURIComponent(url.pathname.slice(grants.length)).replace(
        /^bot:/,
        "",
      );
      if (method === "PUT" && !reachable.includes(ref)) reachable.push(ref);
      if (method === "DELETE") reachable.splice(reachable.indexOf(ref), 1);
      return method === "PUT"
        ? Response.json({ kind: "bot", ref, botId: "planner" })
        : new Response(null, { status: 204 });
    }
    return (
      answerBotsList(input, init, { ...bots, pageSize: 50 }) ??
      Response.json({ error: "not served" }, { status: 404 })
    );
  }) as unknown as typeof fetch;
  return requests;
}

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <HandoffPanel agentId="planner" />
    </QueryClientProvider>,
  );
}

const checked = (element: HTMLElement) =>
  element.getAttribute("aria-checked") === "true" ||
  element.hasAttribute("data-checked");

test("each Bot this one may ask has a switch, on, and the others are found by typing", async () => {
  const requests = serving({ canGrant: true, reachable: ["research"] });
  const view = draw();
  const research = await view.findByRole("switch", {
    name: "Let this Bot ask Research",
  });
  expect(checked(research)).toBe(true);
  // Writer may not be asked, so it is not a row: it is found in the box.
  expect(
    view.queryByRole("switch", { name: "Let this Bot ask Writer" }),
  ).toBeNull();
  expect(
    view.getByRole("combobox", { name: "Find a Bot to let this Bot ask" }),
  ).toBeTruthy();
  // How many it may ask, after the section's title.
  expect(
    view.container.querySelector('[data-slot="page-section-count"]')
      ?.textContent,
  ).toBe("1");
  expect(requests).toContain(`GET ${botOperationPath("planner", "handoff")}`);
  expect(requests.filter((line) => line.includes("/api/agents"))).toEqual([]);
});

test("with hundreds of Bots it never reads the whole list, and typing finds and allows one past the first page", async () => {
  const requests = serving(
    { canGrant: true, reachable: ["research"] },
    { visible: MANY },
  );
  const view = draw();
  await view.findByRole("switch", { name: "Let this Bot ask Research" });

  const person = userEvent.setup({ document });
  await person.type(
    view.getByRole("combobox", { name: "Find a Bot to let this Bot ask" }),
    "zeph",
  );
  const found = await view.findByRole(
    "option",
    { name: "Zephyr, Forecasts" },
    { timeout: 2000 },
  );
  // The server was asked, with what was typed.
  expect(
    requests.some(
      (line) =>
        line.startsWith(`GET ${BOTS_PATH}?`) && line.includes("search=zeph"),
    ),
  ).toBe(true);
  // A Bot it may already ask is listed as such, and can't be chosen again.
  await person.clear(
    view.getByRole("combobox", { name: "Find a Bot to let this Bot ask" }),
  );
  await person.type(
    view.getByRole("combobox", { name: "Find a Bot to let this Bot ask" }),
    "resea",
  );
  const already = await view.findByRole(
    "option",
    { name: "Research, Reads, can ask it" },
    { timeout: 2000 },
  );
  expect(already.getAttribute("aria-disabled")).toBe("true");
  expect(found).toBeTruthy();

  await person.clear(
    view.getByRole("combobox", { name: "Find a Bot to let this Bot ask" }),
  );
  await person.type(
    view.getByRole("combobox", { name: "Find a Bot to let this Bot ask" }),
    "zeph",
  );
  await person.click(
    await view.findByRole(
      "option",
      { name: "Zephyr, Forecasts" },
      { timeout: 2000 },
    ),
  );
  // Chosen is allowed: the grant is sent, and Zephyr gets its switch, on.
  await waitFor(() =>
    expect(requests).toContain(
      `PUT ${botPath("planner")}/grants/${encodeURIComponent("bot:zephyr")}`,
    ),
  );
  await waitFor(() =>
    expect(
      checked(view.getByRole("switch", { name: "Let this Bot ask Zephyr" })),
    ).toBe(true),
  );

  // Not one page of the whole list past the first was read, for the rows or the search.
  expect(requests.filter(readsOnPastFirstPage)).toEqual([]);
});

test("a Bot this person hid is still a row while it may be asked, and switching it off takes the grant away", async () => {
  const requests = serving(
    { canGrant: true, reachable: ["writer"] },
    {
      visible: ROSTER.filter((bot) => bot.id !== "writer"),
      hidden: [{ ...ROSTER[2]!, hidden: true }],
    },
  );
  const view = draw();
  const writer = await view.findByRole("switch", {
    name: "Let this Bot ask Writer",
  });
  expect(view.getByText("Writes · hidden from your Bots list")).toBeTruthy();
  await userEvent.setup({ document }).click(writer);
  await waitFor(() =>
    expect(requests).toContain(
      `DELETE ${botPath("planner")}/grants/${encodeURIComponent("bot:writer")}`,
    ),
  );
});

test("where handing work on is off, the panel says so and keeps the switches", async () => {
  serving({ enabled: false, canGrant: true, reachable: ["research"] });
  const view = draw();
  expect(await view.findByText("Handoffs are off")).toBeTruthy();
  expect(
    await view.findByRole("switch", { name: "Let this Bot ask Research" }),
  ).toBeTruthy();
});

test("a Bot that can't hand work on keeps its old grant to take away, and offers no search", async () => {
  serving({ canGrant: true, grantable: false, reachable: ["research"] });
  const view = draw();
  expect(await view.findByText("Can't hand off work")).toBeTruthy();
  expect(
    await view.findByRole("switch", { name: "Let this Bot ask Research" }),
  ).toBeTruthy();
  expect(view.queryByRole("combobox")).toBeNull();
});

test("with no other Bot at all, it says so instead of offering a search", async () => {
  serving({ canGrant: true, reachable: [] }, { visible: [ROSTER[0]!] });
  const view = draw();
  expect(await view.findByText("No other Bots yet")).toBeTruthy();
  expect(view.queryByRole("combobox")).toBeNull();
});

test("someone who can't change it, with nothing granted, is shown nothing", async () => {
  const requests = serving({ canGrant: false, reachable: [] });
  const view = draw();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(requests).toContain(`GET ${botOperationPath("planner", "handoff")}`);
  expect(view.container.textContent).toBe("");
});
