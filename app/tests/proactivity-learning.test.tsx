import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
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
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { LearnedNote } from "@/components/suggestions/proactivity-page";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ProactivityLook } from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { answerBotsList } from "./bots-api";
import {
  CHECK_IN_ITEMS_PATH,
  CHECK_INS_PATH,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Proactivity tab and its What it has learned screen: Useful and Not useful on what it
 * raised, what it has learned from them (which the person can rewrite), and the notice when it
 * paused because nothing got an answer.
 *
 * The fake server keeps the server's own rules for what each answer does: Not useful hides the item
 * and both write a line in the note, a rewrite is stored trimmed, and Turn back on clears the pause.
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

const BOT = "expenses";
const AGENT = { id: BOT, name: "Expenses", endpoint: null } as AgentProfile;
const NOTE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-note`;
const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-pause`;

type Item = {
  id: string;
  botId: string;
  status: "open" | "dismissed" | "started";
  title: string;
  feedback: null | {
    verdict: string;
    reasons: string[];
    ownWords: string | null;
    at: string;
  };
};

const item = (id: string, title: string): Item => ({
  id,
  botId: BOT,
  status: "open",
  title,
  feedback: null,
});

const shaped = (one: Item) => ({
  checkInId: "c1",
  deliveredAt: null,
  resolvedAt: null,
  detail: "",
  sourceApp: null,
  sourceRef: null,
  sourceLink: null,
  pingId: null,
  createdAt: "2026-12-01T10:00:00Z",
  ...one,
});

/** The Bot's one proactive check, which raised the items. */
const CHECK = {
  id: "c1",
  botId: BOT,
  conversationId: "own-expenses",
  focus: "",
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 1440,
  followsChiefOfStaff: false,
  nextRunAt: "2099-01-01T09:00:00Z",
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
};

let items: Item[] = [];
/** The Bot's looks, as `listProactivityActivity` answers them for Recent looks. */
let looks: ProactivityLook[] = [];
afterEach(() => {
  looks = [];
});
let note = "";
let paused = false;
const sent: { method: string; path: string; body: unknown }[] = [];

function serving() {
  sent.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const listed = answerBotsList(input, init, {
      visible: [{ id: BOT, name: "Expenses" }],
    });
    if (listed) return listed;
    if (method !== "GET") sent.push({ method, path, body });

    const feedback = path.match(/\/check-in-items\/([^/]+)\/feedback$/);
    if (feedback && method === "POST") {
      const one = items.find((candidate) => candidate.id === feedback[1]);
      if (!one) return Response.json({ error: "not found" }, { status: 404 });
      one.feedback = {
        verdict: body.verdict,
        reasons: body.reasons ?? [],
        ownWords: body.ownWords ?? null,
        at: "2026-12-07T10:00:00Z",
      };
      if (body.verdict === "not_useful") {
        one.status = "dismissed";
        const why = [...(body.reasons ?? []), body.ownWords]
          .filter(Boolean)
          .join("; ");
        note += `${note ? "\n" : ""}- Not worth raising: "${one.title}"${why ? ` (${why})` : ""}`;
      } else {
        note += `${note ? "\n" : ""}- Worth raising: "${one.title}"`;
      }
      return Response.json({ checkInItem: shaped(one) });
    }
    if (path === NOTE_PATH) {
      if (method === "PATCH") note = String(body.content).trim();
      return Response.json({
        checkInNote: {
          botId: BOT,
          content: note,
          updatedAt: note ? "2026-12-07T10:00:00Z" : null,
          writtenAt: null,
        },
      });
    }
    if (path === PAUSE_PATH) {
      if (method === "DELETE") {
        paused = false;
        return new Response(null, { status: 204 });
      }
      return Response.json({
        pause: paused
          ? {
              botId: BOT,
              pausedAt: "2026-12-06T10:00:00Z",
              why: "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
            }
          : null,
      });
    }
    if (path === CHECK_IN_ITEMS_PATH)
      return Response.json({
        checkInItems: items.filter((one) => one.status === "open").map(shaped),
        nextCursor: null,
      });
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: [CHECK],
        allowed: true,
        nextCursor: null,
      });
    if (path.endsWith("/proactivity/activity"))
      return Response.json({ looks, nextCursor: null });
    return Response.json({});
  }) as unknown as typeof fetch;
}

// In a router, as in the app: the tab's rows carry links. The tab, then its learned screen.
function draw() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <ProactivityTab agent={AGENT} />
          <LearnedNote agentId={BOT} titled={false} />
        </>
      ),
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Not useful with a reason and the person's words hides the item and becomes a line the person can read", async () => {
  items = [
    item("i1", "Chase the March invoice"),
    item("i2", "Lunch menu changed"),
  ];
  note = "";
  paused = false;
  serving();
  const view = draw();
  await view.findByText("Lunch menu changed");

  const row = view.getByText("Lunch menu changed").closest("[data-slot=item]");
  const scope = row instanceof HTMLElement ? within(row) : view;
  fireEvent.click(scope.getByRole("button", { name: "Not useful" }));
  const popover = await view.findByText("Why wasn't it useful?");
  const panel = popover.closest("[data-slot=popover-content]");
  const inside = panel instanceof HTMLElement ? within(panel) : view;
  fireEvent.click(inside.getByRole("button", { name: "Too small" }));
  // Typed, not set: the box is a Base UI input, which reads keystrokes.
  const user = userEvent.setup({ document });
  await user.type(
    inside.getByLabelText("In your own words"),
    "  only menus with prices  ",
  );
  fireEvent.click(inside.getByRole("button", { name: "Not useful" }));

  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "POST",
      path: `${CHECK_IN_ITEMS_PATH}/i2/feedback`,
      body: {
        verdict: "not_useful",
        reasons: ["too_small"],
        ownWords: "only menus with prices",
      },
    }),
  );
  // Hidden, like Hide; the other item stays.
  await waitFor(() =>
    expect(view.queryByText("Lunch menu changed")).toBeNull(),
  );
  expect(view.getByText("Chase the March invoice")).toBeTruthy();
  // The page's note reads what the server wrote from it.
  const box = view.getByLabelText("What it has learned") as HTMLTextAreaElement;
  await waitFor(() =>
    expect(box.value).toBe(
      '- Not worth raising: "Lunch menu changed" (too_small; only menus with prices)',
    ),
  );

  // Useful is one press, and leaves the item where it is, marked.
  fireEvent.click(view.getByRole("button", { name: "Useful" }));
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Useful" }).getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  expect(sent).toContainEqual({
    method: "POST",
    path: `${CHECK_IN_ITEMS_PATH}/i1/feedback`,
    body: { verdict: "useful" },
  });
  expect(view.getByText("Chase the March invoice")).toBeTruthy();
});

test("the person rewrites what the Bot has learned, and it saves as written", async () => {
  items = [];
  note = '- Not worth raising: "Lunch menu changed" (too_small)';
  paused = false;
  serving();
  const view = draw();
  const box = (await view.findByLabelText(
    "What it has learned",
  )) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toContain("Lunch menu changed"));
  const save = view.getByRole("button", { name: "Save" });
  // Nothing changed, nothing to save.
  expect(save.hasAttribute("disabled")).toBe(true);

  const user = userEvent.setup({ document, delay: null });
  await user.clear(box);
  await user.type(box, "Only raise invoices over $1,000.{Enter}");
  expect(save.hasAttribute("disabled")).toBe(false);
  fireEvent.click(save);
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "PATCH",
      path: NOTE_PATH,
      body: { content: "Only raise invoices over $1,000.\n" },
    }),
  );
  await view.findByText("Saved");
  expect(box.value).toBe("Only raise invoices over $1,000.");

  // Over the limit can't be saved, and says so.
  await user.type(box, "x".repeat(2001 - box.value.length));
  expect(view.getByText(/of 2000 characters/).textContent).toBe(
    "2001 of 2000 characters",
  );
  expect(save.hasAttribute("disabled")).toBe(true);
});

test("a paused Bot says why on its tab, and Turn back on turns it back on", async () => {
  items = [];
  note = "";
  paused = true;
  serving();
  const view = draw();
  expect(await view.findByText("Proactivity is paused")).toBeTruthy();
  expect(
    view.getByText(
      "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
    ),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Turn back on" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "DELETE",
      path: PAUSE_PATH,
      body: undefined,
    }),
  );
  await waitFor(() =>
    expect(view.queryByText("Proactivity is paused")).toBeNull(),
  );
});

/*
 * FOUND BY THE PAUSE-AND-ASK JOURNEY (12 Dec 2026): a look paused at its limit, waiting on the person,
 * read "Looking now." in Recent looks. Its state reads running; `pausedRunId` says it waits, and
 * every reader asks the one rule (shared/paused-look.ts).
 */
test("Recent looks: a look paused at its limit reads as waiting on the person, never as looking", async () => {
  items = [];
  note = "";
  paused = false;
  const running = {
    state: "running" as const,
    raised: 0,
    heldBack: 0,
    skipReason: null,
    why: null,
  };
  const of = (id: string, pausedRunId?: string | null): ProactivityLook => ({
    id,
    kind: "look",
    bot: { id: BOT, name: "Expenses", avatarSeed: BOT },
    chiefOfStaff: false,
    checkInId: "c1",
    startedAt: "2026-12-07T10:00:00Z",
    finishedAt: null,
    wake: { source: "schedule" },
    round: null,
    reads: { total: 0, apps: [] },
    outcome: pausedRunId === undefined ? running : { ...running, pausedRunId },
    looks: 1,
    runNow: false,
    heldBack: [],
  });
  // Paused; under way; and from a server that predates `pausedRunId`, read as under way.
  looks = [of("paused", "paused-1"), of("under-way", null), of("older")];
  serving();
  const view = draw();
  await waitFor(() =>
    expect(
      view.container.querySelectorAll("[data-row=recent-look]").length,
    ).toBe(3),
  );
  expect(
    [
      ...view.container.querySelectorAll<HTMLElement>("[data-row=recent-look]"),
    ].map((row) => row.getAttribute("data-waiting")),
  ).toEqual(["true", "false", "false"]);
});
