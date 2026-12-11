import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditRoutineRoutePage } from "@/components/routines/edit-routine-page";
import { RoutineRoutePage } from "@/components/routines/routine-page";
import { cronFrom, scheduleFrom } from "@/lib/routines/form";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { answerBotsList } from "./bots-api";
import { pathOf, ROUTINES_PATH, routineRunsPath } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Edit routine, a screen opened from Edit on a routine's page. A routine could only be deleted and
 * made again, which lost its runs. Now its name, what it does, its schedule and its time zone change
 * in place, through the API's updateRoutine, and the routine's page shows what was saved.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ROUTINE: RoutineRecord = {
  id: "routine-1",
  botId: "lead-desk",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "Europe/Madrid",
  instruction: "Send me a summary of yesterday's new leads",
  title: "Morning leads",
  conversation: {
    id: "conversation-1",
    name: "Lead Desk",
    title: "Leads",
    gone: false,
  },
  enabled: true,
  nextRunAt: "2099-01-01T08:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
};

/** What the server says a cron is, for the ones these tests send. */
const WORDS: Record<string, string> = {
  "0 9 * * 1-5": "Weekdays at 09:00",
  "30 7 * * 3": "Wednesdays at 07:30",
  "0 9,17 * * *": "0 9,17 * * *",
};

/**
 * The server: one routine, changed by updateRoutine as the real one changes it, or refused with
 * `refusal`. Every change it was sent is kept, in order.
 */
function serving(
  routine: RoutineRecord = ROUTINE,
  refusal?: { status: number; detail: string },
) {
  let current = routine;
  const changes: Record<string, unknown>[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = init?.method ?? "GET";
    if (path === `${ROUTINES_PATH}/${routine.id}` && method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      changes.push(body);
      if (refusal)
        return Response.json(
          { status: refusal.status, detail: refusal.detail },
          {
            status: refusal.status,
            headers: { "content-type": "application/problem+json" },
          },
        );
      current = {
        ...current,
        ...(body.title !== undefined ? { title: body.title || null } : {}),
        ...(body.instruction !== undefined
          ? { instruction: body.instruction }
          : {}),
        ...(body.cron !== undefined
          ? { cron: body.cron, schedule: WORDS[body.cron] ?? body.cron }
          : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
      };
      return Response.json({ routine: current });
    }
    if (path === routineRunsPath(routine.id))
      return Response.json({ runs: [], nextCursor: null });
    if (path === ROUTINES_PATH)
      return Response.json({ routines: [current], nextCursor: null });
    const bots = answerBotsList(path, init, {
      visible: [
        { id: "lead-desk", name: "Lead Desk", avatarSeed: "lead-desk" },
      ],
      hidden: [],
    });
    if (bots) return bots;
    return Response.json({});
  }) as unknown as typeof fetch;
  return changes;
}

function draw(routine: RoutineRecord = ROUTINE) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/routines/schedules/${routine.id}`],
    }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/routines/schedules/$routineId",
        component: () => <RoutineRoutePage routineId={routine.id} />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/routines/schedules/$routineId/edit",
        component: () => <EditRoutineRoutePage routineId={routine.id} />,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** What a person does to replace a field's text: select all of it, delete it, type the new. */
async function replaceText(
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  text: string,
) {
  await user.click(field);
  await user.keyboard("{Control>}a{/Control}{Delete}");
  if (text) await user.type(field, text);
}

/** Edit, on the routine's page, opens Edit routine: a screen of its own, not a dialog. */
async function openEdit(view: ReturnType<typeof draw>) {
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /^Edit routine/ }));
  await view.findByRole("heading", { level: 1, name: "Edit routine" });
  expect(view.queryByRole("dialog")).toBeNull();
  return { user, page: within(view.container) };
}

/** Back on the routine's page, which Save returns to. */
async function backOnRoutine(view: ReturnType<typeof draw>) {
  await waitFor(() =>
    expect(
      view.queryByRole("heading", { level: 1, name: "Edit routine" }),
    ).toBeNull(),
  );
  await view.findByRole("button", { name: /^Edit routine/ });
}

test("the picker reads back exactly the schedules it writes, and no others", () => {
  for (const schedule of [
    { repeat: "daily", time: "08:15", weekday: "1", monthDay: "1" },
    { repeat: "weekdays", time: "09:00", weekday: "1", monthDay: "1" },
    { repeat: "weekly", time: "07:30", weekday: "3", monthDay: "1" },
    { repeat: "monthly", time: "18:45", weekday: "1", monthDay: "28" },
    { repeat: "hourly", time: "09:00", weekday: "1", monthDay: "1" },
  ] as const)
    expect(scheduleFrom(cronFrom(schedule))).toEqual(schedule);
  // What a Bot can write and the picker can't say.
  for (const cron of [
    "*/15 * * * *",
    "0 9,17 * * *",
    "0 9 * * 1,3",
    "0 9 31 * *",
    "0 9 1 1 *",
    "15 * * * *",
    "0 9 * * 7",
  ])
    expect(scheduleFrom(cron)).toBeNull();
});

test("Edit routine opens with what the routine is now", async () => {
  serving();
  const view = draw();
  const { page } = await openEdit(view);
  expect((page.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Morning leads",
  );
  expect((page.getByLabelText("What to do") as HTMLTextAreaElement).value).toBe(
    ROUTINE.instruction,
  );
  expect(page.getByLabelText("Schedule").textContent).toContain(
    "Every weekday",
  );
  expect((page.getByLabelText("Time") as HTMLInputElement).value).toBe("09:00");
  expect((page.getByLabelText("Time zone") as HTMLInputElement).value).toBe(
    "Europe/Madrid",
  );
});

test("saving changes what to do and when it runs, and the page shows it", async () => {
  const changes = serving();
  const view = draw();
  const { user, page } = await openEdit(view);
  await replaceText(
    user,
    page.getByLabelText("What to do"),
    "Send me this week's new leads",
  );
  await user.click(page.getByLabelText("Schedule"));
  await user.click(await view.findByRole("option", { name: "Every week" }));
  await user.click(await view.findByLabelText("Day of the week"));
  await user.click(await view.findByRole("option", { name: "Wednesday" }));
  await replaceText(user, page.getByLabelText("Time"), "07:30");
  expect(
    page.getByText("Every Wednesday at 7:30 AM", { exact: false }),
  ).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Save" }));

  await backOnRoutine(view);
  // Only what changed was sent: the name and the time zone were left alone.
  expect(changes).toEqual([
    { instruction: "Send me this week's new leads", cron: "30 7 * * 3" },
  ]);
  await view.findByText("Send me this week's new leads");
  expect(
    (await view.findAllByText("Wednesdays at 07:30")).length,
  ).toBeGreaterThan(0);
});

test("a schedule the picker can't say is kept unless another is picked", async () => {
  const custom: RoutineRecord = {
    ...ROUTINE,
    cron: "0 9,17 * * *",
    schedule: "0 9,17 * * *",
  };
  const changes = serving(custom);
  const view = draw(custom);
  const { user, page } = await openEdit(view);
  expect(page.getByLabelText("Schedule").textContent).toContain("0 9,17 * * *");
  // No time to pick while it is kept: the schedule is the one it has.
  expect(page.queryByLabelText("Time")).toBeNull();
  await replaceText(user, page.getByLabelText("Name"), "Twice-daily leads");
  await user.click(page.getByRole("button", { name: "Save" }));
  await backOnRoutine(view);
  expect(changes).toEqual([{ title: "Twice-daily leads" }]);
});

test("clearing the time zone's search, with its × or Escape, keeps the routine's time zone", async () => {
  const changes = serving();
  const view = draw();
  const { user, page } = await openEdit(view);
  const zone = page.getByLabelText("Time zone") as HTMLInputElement;
  await user.click(zone);
  // The open list hides the page behind it from the accessibility tree, the box's × with it.
  await user.click(
    page.getByRole("button", { name: "Clear search", hidden: true }),
  );
  expect(zone.value).toBe("");
  expect(document.activeElement).toBe(zone);
  await user.type(zone, "Tok");
  await user.keyboard("{Escape}");
  expect(zone.value).toBe("");
  await replaceText(user, page.getByLabelText("Name"), "Leads");
  // Left, the box shows the zone still chosen.
  await waitFor(() => expect(zone.value).toBe("Europe/Madrid"));
  await user.click(page.getByRole("button", { name: "Save" }));
  await backOnRoutine(view);
  // Only the name was sent: emptying the search chose no other zone.
  expect(changes).toEqual([{ title: "Leads" }]);
});

/*
 * Reported in dogfooding: the same routine open in two tabs. One set it to 10:00 and saved; the other
 * then only renamed it and saved, and the routine went back to 09:00 with no warning. The second
 * tab's page compared its form (09:00, from when it opened) with the routine as refetched (10:00), so
 * the rename sent the old time too. A save sends only what this page changed since it opened.
 */
test("renaming in a second tab keeps the time another tab saved since", async () => {
  const changes = serving();
  const view = draw();
  const { user, page } = await openEdit(view);
  expect((page.getByLabelText("Time") as HTMLInputElement).value).toBe("09:00");

  // The other tab sets 10:00 and saves, through the same server.
  await fetch(`http://openbot.invalid${ROUTINES_PATH}/${ROUTINE.id}`, {
    method: "PATCH",
    body: JSON.stringify({ cron: "0 10 * * 1-5" }),
  });
  // This tab reads the routine again, as it does when the person comes back to it.
  await queryClient.invalidateQueries();
  await waitFor(() =>
    expect(
      queryClient
        .getQueriesData<{ routines: RoutineRecord[] }>({})
        .some(([, data]) =>
          data?.routines?.some((row) => row.cron === "0 10 * * 1-5"),
        ),
    ).toBe(true),
  );

  await replaceText(user, page.getByLabelText("Name"), "Leads at ten");
  await user.click(page.getByRole("button", { name: "Save" }));
  await backOnRoutine(view);

  // This tab sent the name alone, so the time stays the one the other tab saved.
  expect(changes).toEqual([
    { cron: "0 10 * * 1-5" },
    { title: "Leads at ten" },
  ]);
  const saved = queryClient
    .getQueriesData<{ routines: RoutineRecord[] }>({})
    .flatMap(([, data]) => data?.routines ?? [])
    .find((row) => row.id === ROUTINE.id);
  expect(saved?.cron).toBe("0 10 * * 1-5");
  expect(saved?.title).toBe("Leads at ten");
});

test("a refusal is said on the page, which stays open", async () => {
  const changes = serving(ROUTINE, {
    status: 400,
    detail: "Routines may run at most every 15 minutes.",
  });
  const view = draw();
  const { user, page } = await openEdit(view);
  await user.click(page.getByLabelText("Schedule"));
  await user.click(await view.findByRole("option", { name: "Every hour" }));
  await user.click(page.getByRole("button", { name: "Save" }));
  expect((await page.findByRole("alert")).textContent).toBe(
    "Routines may run at most every 15 minutes.",
  );
  expect(
    view.getByRole("heading", { level: 1, name: "Edit routine" }),
  ).toBeTruthy();
  expect(changes).toEqual([{ cron: "0 * * * *" }]);
});

test("an empty What to do is not saved", async () => {
  const changes = serving();
  const view = draw();
  const { user, page } = await openEdit(view);
  await replaceText(user, page.getByLabelText("What to do"), "");
  await user.click(page.getByRole("button", { name: "Save" }));
  expect(await page.findByText("Say what the Bot should do.")).toBeTruthy();
  expect(changes).toEqual([]);
});

test("Cancel goes back to the routine's page and sends nothing", async () => {
  const changes = serving();
  const view = draw();
  const { user, page } = await openEdit(view);
  await replaceText(user, page.getByLabelText("Name"), "Evening leads");
  await user.click(page.getByRole("button", { name: "Cancel" }));
  await backOnRoutine(view);
  expect(changes).toEqual([]);
  expect(
    view.getByRole("heading", { level: 1, name: "Morning leads" }),
  ).toBeTruthy();
});

test("Edit is the page's one action, and the switch and Delete are rows of its actions", async () => {
  serving();
  const view = draw();
  const edit = await view.findByRole("button", { name: /^Edit routine/ });
  expect(edit.getAttribute("href")).toBe("/routines/schedules/routine-1/edit");
  const header = view.getByRole("heading", { level: 1 }).closest("header");
  expect(header?.contains(edit)).toBe(true);
  expect(header?.querySelector('[role="switch"]')).toBeNull();
  const actions = view
    .getByRole("switch", {
      name: "Turn on the routine scheduled Weekdays at 09:00",
    })
    .closest('[data-slot="page-rows"]');
  const remove = view.getByRole("button", {
    name: "Delete the routine scheduled Weekdays at 09:00",
  });
  // Delete is the last row of the same card, never a section of its own under the page.
  expect(remove.closest('[data-slot="page-rows"]')).toBe(actions);
  expect(actions?.lastElementChild).toBe(remove);
});
