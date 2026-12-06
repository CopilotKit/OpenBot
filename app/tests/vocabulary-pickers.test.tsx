import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import type { WhatIfAction } from "@openbot/shared/what-if";
import { parseSearchText } from "@/lib/search-text";
import { handOver } from "@/lib/what-if/handover";
import { Route as WhatIfRoute } from "@/routes/_authed/admin/what-if";
import { AUDIT_PATH, auditPage } from "./audit-api";
import { settleReactWork } from "./settle-react-work";
import answers from "./what-if.fixture.json";

/**
 * The Bot and Person pickers of Admin > Audit's filter chips and of What would happen, for an
 * organization of tens of thousands of people, each with their own copy of the Bots OpenBot starts
 * with.
 *
 * FOUND: each menu listed the whole vocabulary, which read every Bot (and people up to 1,000) every
 * time it opened. Where the server pages them, the vocabulary is asked without its Bots and people
 * and with its counts over the last 90 days, and a picker searches the server a page at a time:
 * the Bots by name or by whose each is (listAuditVocabularyBots, listWhatIfVocabularyBots), people
 * by the members list. A chip names what was picked. Against an OpenBot older than the pickers (the
 * address answers a plain 404, and the vocabulary still lists everything), the menus are as before.
 *
 * The pages through their real data functions, with `fetch` answering as the server does.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());

const originalFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const ORG = "/api/v2/organizations/default";
const DANA = { id: "dana", name: "Dana Reyes", email: "dana@example.com" };
const SAM = { id: "user_8d2f", name: "Sam Lee", email: "sam@example.com" };
const LEE = { id: "lee", name: null, email: "lee@example.com" };
const COPY = (owner: typeof DANA | typeof LEE) => ({
  id: `general-assistant-${owner.id}`,
  name: "General Assistant",
  owner,
});
const KNOWLEDGE = { id: "knowledge", name: "Knowledge", owner: null };
const member = (person: {
  id: string;
  name: string | null;
  email: string;
}) => ({
  ...person,
  image: null,
  role: "member",
  joinedAt: "2026-11-01T09:00:00.000Z",
  removable: false,
  assignableRoles: [],
});

type Picker = "audit-events" | "what-if";

/** The server as an OpenBot that pages its pickers answers them, every request kept. */
function serve(
  extra: Record<string, unknown> = {},
  { pages = true }: { pages?: boolean } = {},
) {
  const asked: URL[] = [];
  const bodies: Record<string, unknown> = {};
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      asked.push(url);
      if (init?.body) bodies[url.pathname] = JSON.parse(String(init.body));
      const search = url.searchParams.get("search") ?? "";
      const picker = /\/(audit-events|what-if)\/vocabulary\/bots$/.exec(
        url.pathname,
      )?.[1] as Picker | undefined;
      if (picker && pages) {
        if (search === "dana")
          return Response.json({ bots: [COPY(DANA)], nextCursor: null });
        if (search) return Response.json({ bots: [], nextCursor: null });
        return url.searchParams.get("cursor") === "page-2"
          ? Response.json({ bots: [KNOWLEDGE], nextCursor: null })
          : Response.json({
              bots: [COPY(DANA), COPY(LEE)],
              nextCursor: "page-2",
            });
      }
      if (url.pathname === `${ORG}/members`)
        return Response.json({
          members: search === "dana" ? [member(DANA)] : [],
          nextCursor: null,
        });
      if (url.pathname === AUDIT_PATH) return auditPage([]);
      if (url.pathname in extra) return Response.json(extra[url.pathname]);
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { asked, bodies };
}

function client() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryData(agentKeys.list(true), []);
  return queryClient;
}

function renderAudit() {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage ask /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The vocabulary of an OpenBot that pages: no Bots and no people, the rest as it was. */
const PAGED_AUDIT_VOCABULARY = {
  bots: [],
  people: [],
  apps: [{ key: "gmail", name: "Gmail" }],
  tools: [],
  rules: [],
};

const chips = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll("[data-audit-chip]")].map(
    (chip) => chip.textContent,
  );

test("Audit's Bot filter searches the Bots a page at a time, by name or by whose each is, and its chip names the copy picked", async () => {
  const { asked } = serve({
    [`${AUDIT_PATH}/vocabulary`]: PAGED_AUDIT_VOCABULARY,
  });
  const view = renderAudit();
  const user = userEvent.setup({ document });
  await view.findByText("0 events");

  await user.click(view.getByRole("button", { name: "Add filter" }));
  await user.click(await view.findByRole("menuitem", { name: "Bot" }));

  // A search box, with the first page under it: every copy says whose it is.
  const box = await view.findByRole("combobox", {
    name: "Search Bots or owners",
  });
  // Nothing is picked yet, so there is nothing to clear.
  expect(view.queryByRole("button", { name: "Clear filters" })).toBe(null);
  const list = await view.findByRole("listbox", { name: "Bots" });
  await waitFor(() =>
    expect(
      [...list.querySelectorAll("[role=option]")].map((row) => row.textContent),
    ).toEqual([
      "General AssistantDana Reyes · dana@example.com",
      "General Assistantlee@example.com",
    ]),
  );
  // The rest of the list on demand, from where the first page ended.
  await user.click(view.getByRole("button", { name: "Show more" }));
  await view.findByText("For everyone");
  expect(
    asked.some(
      (url) =>
        url.pathname === `${AUDIT_PATH}/vocabulary/bots` &&
        url.searchParams.get("cursor") === "page-2",
    ),
  ).toBe(true);

  // Typed words go to the server, which finds the owner's copy.
  await user.type(box, "dana");
  await waitFor(() =>
    expect(
      asked.some(
        (url) =>
          url.pathname === `${AUDIT_PATH}/vocabulary/bots` &&
          url.searchParams.get("search") === "dana",
      ),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(list.querySelectorAll("[role=option]")).toHaveLength(1),
  );
  await user.keyboard("{Enter}");

  // The chip names the copy by whose it is, and the trail is asked for that Bot's rows.
  await waitFor(() =>
    expect(chips(view)).toContain("Bot: General Assistant (Dana Reyes)"),
  );
  await waitFor(() =>
    expect(
      asked
        .filter((url) => url.pathname === AUDIT_PATH)
        .at(-1)
        ?.searchParams.get("bot"),
    ).toBe("general-assistant-dana"),
  );

  // The vocabulary the other menus read was asked without its Bots and people, over a window.
  const vocabulary = asked.find(
    (url) => url.pathname === `${AUDIT_PATH}/vocabulary`,
  );
  expect(vocabulary?.searchParams.get("omit")).toBe("bots,people");
  const since = Date.parse(vocabulary?.searchParams.get("since") ?? "");
  expect(Math.round((Date.now() - since) / 86_400_000)).toBe(90);
});

test("Audit's Person filter searches the organization's members, and its chip names the person picked", async () => {
  const { asked } = serve({
    [`${AUDIT_PATH}/vocabulary`]: PAGED_AUDIT_VOCABULARY,
  });
  const view = renderAudit();
  const user = userEvent.setup({ document });
  await view.findByText("0 events");

  await user.click(view.getByRole("button", { name: "Add filter" }));
  await user.click(await view.findByRole("menuitem", { name: "Person" }));
  await user.type(
    await view.findByRole("combobox", { name: "Search people" }),
    "dana",
  );
  await user.click(await view.findByRole("option", { name: /Dana Reyes/ }));

  await waitFor(() => expect(chips(view)).toContain("Person: Dana Reyes"));
  await waitFor(() =>
    expect(
      asked
        .filter((url) => url.pathname === AUDIT_PATH)
        .at(-1)
        ?.searchParams.get("actorUserId"),
    ).toBe("dana"),
  );
  expect(
    asked.some(
      (url) =>
        url.pathname === `${ORG}/members` &&
        url.searchParams.get("search") === "dana",
    ),
  ).toBe(true);
});

test("against an OpenBot older than the pickers, Audit's Bot filter lists the vocabulary's Bots as before", async () => {
  // The older OpenBot answers the picker's address with a plain 404, and the vocabulary in full.
  serve(
    {
      [`${AUDIT_PATH}/vocabulary`]: {
        ...PAGED_AUDIT_VOCABULARY,
        bots: [{ id: "inbox", name: "Inbox triage" }],
        people: [DANA],
      },
    },
    { pages: false },
  );
  const view = renderAudit();
  const user = userEvent.setup({ document });
  await view.findByText("0 events");

  await user.click(view.getByRole("button", { name: "Add filter" }));
  // A submenu of ticks, as it always was.
  await user.click(await view.findByRole("menuitem", { name: "Bot" }));
  await view.findByRole("menuitemcheckbox", { name: "Inbox triage" });
  expect(view.queryByRole("combobox", { name: "Search Bots or owners" })).toBe(
    null,
  );
});

function renderWhatIf(entry = "/admin/what-if") {
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const admin = createRoute({
    path: "/admin",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const page = (
    WhatIfRoute as unknown as { update: (options: unknown) => never }
  ).update({
    id: "/what-if",
    path: "/what-if",
    getParentRoute: () => admin,
  });
  const pages = [
    "plugins",
    "permissions",
    "computers",
    "boundaries",
    "approvals",
  ].map((name) =>
    createRoute({
      getParentRoute: () => admin,
      path: `/${name}`,
      component: () => null,
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([admin.addChildren([page, ...pages])]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
    parseSearch: parseSearchText,
  });
  return render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The what-if vocabulary of an OpenBot that pages: no Bots and no people. */
const PAGED_WHAT_IF_VOCABULARY = {
  ...answers.vocabulary,
  bots: [],
  people: [],
};

const whatIfChips = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll("[data-what-if-chip]")].map(
    (chip) => chip.textContent,
  );

test("What would happen picks a Bot from a search, and the action runs as its owner, named on the chips", async () => {
  const { asked } = serve({
    [`${ORG}/what-if/vocabulary`]: PAGED_WHAT_IF_VOCABULARY,
  });
  const view = renderWhatIf();
  const user = userEvent.setup({ document });
  await view.findByText("Choose a Bot.");

  await user.click(view.getByRole("button", { name: /^Bot:/ }));
  await user.type(
    await view.findByRole("combobox", { name: "Search Bots or owners" }),
    "dana",
  );
  // Narrowed by the server to Dana's copy before it is picked.
  const list = await view.findByRole("listbox", { name: "Bots" });
  await waitFor(() =>
    expect(list.querySelectorAll("[role=option]")).toHaveLength(1),
  );
  await user.click(await view.findByRole("option", { name: /Dana Reyes/ }));

  await waitFor(() =>
    expect(whatIfChips(view).slice(0, 2)).toEqual([
      "Bot:General Assistant (Dana Reyes)",
      "Runs as:Dana Reyes",
    ]),
  );
  // Neither is still to choose: the page knows them, though the vocabulary lists nobody.
  expect(view.queryByText("Choose a Bot.")).toBe(null);
  expect(view.queryByText("Choose whose account it runs on.")).toBe(null);
  expect(
    asked
      .find((url) => url.pathname === `${ORG}/what-if/vocabulary`)
      ?.searchParams.get("omit"),
  ).toBe("bots,people");
  expect(
    asked.some(
      (url) =>
        url.pathname === `${ORG}/what-if/vocabulary/bots` &&
        url.searchParams.get("search") === "dana",
    ),
  ).toBe(true);
});

test("an action handed over from Audit's Try a change is named on the chips by the names the explanation gave", async () => {
  serve({ [`${ORG}/what-if/vocabulary`]: PAGED_WHAT_IF_VOCABULARY });
  const handed = handOver(answers.checked.action as WhatIfAction, {
    bot: "General Assistant (Sam Lee)",
    person: SAM.name,
  });
  const view = renderWhatIf(`/admin/what-if?from=${handed.from}`);
  await waitFor(() =>
    expect(whatIfChips(view).slice(0, 2)).toEqual([
      "Bot:General Assistant (Sam Lee)",
      `Runs as:${SAM.name}`,
    ]),
  );
});

test("What would happen names a question's Bot and person from the answer, and checks the action as read", async () => {
  const { bodies } = serve({
    [`${ORG}/what-if/vocabulary`]: PAGED_WHAT_IF_VOCABULARY,
    [`${ORG}/what-if/ask`]: {
      understood: "yes",
      action: answers.checked.action,
      labels: answers.checked.labels,
      missing: null,
    },
    [`${ORG}/what-if/check`]: answers.checked,
  });
  const view = renderWhatIf();
  const user = userEvent.setup({ document });
  await view.findByText("Choose a Bot.");

  await user.type(
    view.getByLabelText("Ask what would happen"),
    "Could the Sales Bot send an email from Gmail when a routine runs it?",
  );
  await user.click(view.getByRole("button", { name: "Ask" }));
  await waitFor(() =>
    expect(whatIfChips(view).slice(0, 2)).toEqual([
      "Bot:Sales",
      `Runs as:${SAM.name}`,
    ]),
  );
  await user.click(view.getByRole("button", { name: "Check" }));
  await view.findByText("What happens");
  expect(
    (bodies[`${ORG}/what-if/check`] as { action: unknown }).action,
  ).toEqual(answers.checked.action);
});
