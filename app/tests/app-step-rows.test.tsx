import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines, ToolLine } from "@/components/channels/tool-line";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * An app's steps are drawn one way, running or done, and say their app once.
 *
 * Reported from the web app, on a Bot listing a person's events: three Google Calendar steps in a
 * row, drawn three ways. The two finished ones read "List events" beside "Googlecalendar", the app's
 * key, while the one still running sat in a box of its own, the app first, "Google Calendar · List
 * events", with a spinner. The box said nothing the row does not: the action, the app, and that it
 * was still going.
 *
 * So a run of steps on one app is that app's line, "Using Google Calendar…" while a step runs and
 * "Used Google Calendar" once it is done, and opened, each step is one row saying what was done, the
 * same row running or done, beside its app's logo, which names the app on hover and to a screen
 * reader. Every step is one more entry in the list, a step on no app included, with its own mark.
 */

const originalFetch = globalThis.fetch;

/** Google Calendar, as the apps added here list it. Its key in words would be "Googlecalendar". */
const APP = {
  id: "googlecalendar",
  title: "Google Calendar",
  logo: "https://apps.example/google-calendar.svg",
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      {
        const approvals = approvalInboxResponse(url.pathname, {
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
        if (approvals) return approvals;
      }
      if (url.pathname === "/api/v2/organizations/default/apps")
        return Response.json({ apps: [APP], nextCursor: null });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const LIST_EVENTS = "mcp__googlecalendar__list_events";
const EVENTS = '{"events":[{"summary":"Design review"}]}';
const NOTE =
  '[OpenBot: this answer is 40,000 characters long, in 3 parts. This is part 2 of 3: characters 18,000 to 36,000. To read part 3, call read_result_part with {"tool":"mcp__googlecalendar__list_events","arguments":{},"part":3}.]';

/** One call, answered unless `result` is left out. */
function call(
  id: string,
  name: string,
  args: object,
  result?: string,
): Message[] {
  return [
    {
      id: `a-${id}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: `t-${id}`,
            role: "tool" as const,
            toolCallId: id,
            content: result,
          },
        ]),
  ];
}

const ASKED: Message = {
  id: "u1",
  role: "user",
  content: "What's on my calendar this week?",
};

/**
 * The Bot's answer starting after its steps. Until it does, a line whose steps are all answered says
 * "Thinking" (`thinkingInLine`); once it speaks, the line says what was done.
 */
const SAID: Message = {
  id: "said",
  role: "assistant",
  content: "Here's your week.",
};

/** The turn from the report: events listed, the next part of that answer read, events listed again. */
function turn(lastAnswered: boolean): Message[] {
  return [
    ASKED,
    ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
    ...call(
      "part-2",
      "read_result_part",
      { tool: LIST_EVENTS, arguments: {}, part: 2 },
      `${EVENTS}\n\n${NOTE}`,
    ),
    ...call(
      "list-2",
      LIST_EVENTS,
      { timeMin: "2026-12-08" },
      lastAnswered ? EVENTS : undefined,
    ),
  ];
}

function transcript(messages: Message[], busy: boolean) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

/** What a step's line says, in order, and how it is drawn: each part's tag and classes. */
function shapeOf(line: Element) {
  return {
    tag: line.tagName,
    classes: line.className,
    parts: [...line.children].map((part) => part.tagName),
  };
}

/** What a row says, as read: a logo, or a letter standing in for one, is drawn, not read. */
function said(line: Element): string {
  const copy = line.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden]")) hidden.remove();
  return copy.textContent ?? "";
}

/** The app a row's logo names, to a screen reader and on hover (`AppMark`). */
function markOf(line: Element) {
  const mark = line.querySelector('[role="img"]');
  return {
    name: mark?.getAttribute("aria-label"),
    logo: mark?.querySelector("img")?.getAttribute("src"),
  };
}

test("a run of one app's steps is that app's line while it runs, and opens to one row per step", async () => {
  const view = render(transcript(turn(false), true));

  // While a step runs, the run is its app's line, by the app's name, shimmering, and folded.
  const line = await view.findByText("Using Google Calendar…");
  expect(line.closest(".tool-line-running")).not.toBeNull();
  // The turn's one line, closed: its steps are inside it, out of sight until it is opened.
  expect((line.closest("details") as HTMLDetailsElement).open).toBe(false);
  fireEvent.click(line);

  // Opened, one row a step.
  const steps = view.getByRole("list", { name: "Tool steps" });
  const rows = [...steps.querySelectorAll(":scope > li")];
  expect(rows).toHaveLength(3);
  const lines = rows.map(
    (row) => row.querySelector("summary > span:last-child") as Element,
  );
  const [listed, partRead, running] = lines;
  if (!listed || !partRead || !running) throw new Error("Expected 3 lines");

  // What was done, finished or running, and not the app's name again: its logo says it, on every row.
  expect(listed.textContent).toBe("List events");
  expect(partRead.textContent).toBe(
    "Read the next part of an answerList events, part 2 of 3",
  );
  expect(running.textContent).toBe("List eventsIn progress");
  for (const row of lines) expect(markOf(row).name).toBe(APP.title);

  // One shape: no box, no app before the action, the same parts in the same order.
  const done = shapeOf(listed);
  expect(shapeOf(running)).toEqual({ ...done, parts: [...done.parts, "SPAN"] });
  // Only its running says it is running: the label shimmers, and "In progress" where a status goes.
  expect(running.querySelector(".tool-line-running")?.textContent).toBe(
    "List events",
  );
  expect(listed.querySelector(".tool-line-running")).toBeNull();
  // Opened, its rows are drawn at the size every list of steps is.
  expect(steps.className).toContain("text-sm");

  // The app's key is never shown as its name.
  expect(view.container.textContent).not.toContain("Googlecalendar");
  expect(view.container.textContent).not.toContain("googlecalendar");
});

test("answered, the line says what the run did, and its steps stop running and nothing else changes", async () => {
  const view = render(transcript(turn(false), true));
  fireEvent.click(await view.findByText("Using Google Calendar…"));
  const before = shapeOf(
    view
      .getByRole("list", { name: "Tool steps" })
      .querySelector(
        ":scope > li:last-child summary > span:last-child",
      ) as Element,
  );

  // Every step answered and the Bot speaking: the same line reads its words, and opened, its steps
  // have stopped running.
  view.rerender(transcript([...turn(true), SAID], true));
  expect(
    (await view.findAllByText(SAID.content as string)).length,
  ).toBeGreaterThan(0);
  const after = view.getByRole("list", { name: "Tool steps" });
  expect(after.querySelector(".tool-line-running")).toBeNull();
  const last = after.querySelector(
    ":scope > li:last-child summary > span:last-child",
  ) as Element;
  expect(last.textContent).toBe("List events");
  expect(shapeOf(last)).toEqual({
    ...before,
    parts: before.parts.slice(0, -1),
  });
  expect(view.container.textContent).not.toContain("Googlecalendar");
});

test("steps on several apps each draw their app's logo, which names the app", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        ...call(
          "mail-1",
          "mcp__gmail__fetch_emails",
          { query: "is:unread" },
          '{"messages":[]}',
        ),
        SAID,
      ],
      false,
    ),
  );
  // The turn over, its line says what it did, and opened, lists each step beside its app's logo.
  fireEvent.click(await view.findByText("Worked through 2 steps"));
  const lines = [
    ...view
      .getByRole("list", { name: "Tool steps" })
      .querySelectorAll(":scope > li summary > span:last-child"),
  ];
  expect(lines.map(said)).toEqual(["List events", "Fetch emails"]);
  expect(lines.map((line) => markOf(line))).toEqual([
    { name: APP.title, logo: APP.logo },
    expect.objectContaining({ name: "Gmail" }),
  ]);
  // The app's name is the logo's, not written on the row.
  expect(view.queryByText("Google Calendar")).toBeNull();
});

test("resting the pointer on an app's logo names the app", async () => {
  const view = render(
    transcript(
      [ASKED, ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" })],
      true,
    ),
  );
  const mark = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      '[role="img"][aria-label="Google Calendar"]',
    );
    if (!found) throw new Error("Expected the app's logo");
    return found;
  });
  expect(view.queryByText("Google Calendar")).toBeNull();
  fireEvent.pointerEnter(mark, { pointerType: "mouse" });
  fireEvent.mouseEnter(mark);
  fireEvent.pointerMove(mark, { pointerType: "mouse" });
  fireEvent.mouseMove(mark);
  expect(
    await view.findByText("Google Calendar", {}, { timeout: 3000 }),
  ).toBeTruthy();
});

test("a lone call on an app is its app's line from the first call, and a second call joins it without a rename", async () => {
  const turnOf = (...calls: Message[][]) => [ASKED, ...calls.flat()];
  const first = (answered: boolean) =>
    call(
      "list-1",
      LIST_EVENTS,
      { timeMin: "2026-12-01" },
      answered ? EVENTS : undefined,
    );
  const second = (answered: boolean) =>
    call(
      "list-2",
      LIST_EVENTS,
      { timeMin: "2026-12-08" },
      answered ? EVENTS : undefined,
    );

  // One call, running: its app's line, shimmering, folded. Not a line of the action's own that a
  // second call would rename.
  const view = render(transcript(turnOf(first(false)), true));
  const running = await view.findByText("Using Google Calendar…");
  expect(running.closest(".tool-line-running")).not.toBeNull();
  expect((running.closest("details") as HTMLDetailsElement).open).toBe(false);
  const row = running.closest("details");
  expect(row).not.toBeNull();
  await waitFor(() =>
    expect(row?.querySelector("summary img")?.getAttribute("src")).toBe(
      APP.logo,
    ),
  );
  expect(view.container.textContent).not.toContain("Googlecalendar");

  // Answered, the Bot working out its next move: the same line says "Thinking".
  view.rerender(transcript(turnOf(first(true)), true));
  expect(await view.findByText("Thinking")).toBeTruthy();
  expect(view.getByText("Thinking").closest("details")).toBe(row);

  // A second call on the app joins it: the same line, running again, and nothing renamed.
  view.rerender(transcript(turnOf(first(true), second(false)), true));
  expect(await view.findByText("Using Google Calendar…")).toBeTruthy();
  expect(view.getByText("Using Google Calendar…").closest("details")).toBe(row);

  // Opened, it lists both calls.
  fireEvent.click(view.getByText("Using Google Calendar…"));
  const steps = view.getByRole("list", { name: "Tool steps" });
  expect(within(steps).getAllByText("List events")).toHaveLength(2);
});

test("a step that doesn't open keeps the chevron's room in a list where others open, so the rows line up", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        // Given nothing and answered with nothing: nothing to open to.
        ...call("calendars", "mcp__googlecalendar__list_calendars", {}, ""),
        SAID,
      ],
      false,
    ),
  );
  fireEvent.click(await view.findByText("worked through 2 steps"));
  const rows = [
    ...view
      .getByRole("list", { name: "Tool steps" })
      .querySelectorAll(":scope > li"),
  ];
  expect(rows).toHaveLength(2);
  const [opens, doesnt] = rows;
  expect(opens?.querySelector("summary")).not.toBeNull();
  expect(doesnt?.querySelector("summary")).toBeNull();
  // The chevron is 14px and 6px from what follows it: the row without one is drawn 20px in.
  expect(doesnt?.className).toContain("pl-5");
  expect(opens?.className).not.toContain("pl-5");
});

const BETWEEN = "I found the design review. I'm checking next week too.";

/** A finished turn: calls on Google Calendar, `before` then `after` of them with the Bot's words between. */
function splitTurn(before: number, after: number): Message[] {
  const list = (n: number) =>
    call(`list-${n}`, LIST_EVENTS, { timeMin: `2026-12-0${n}` }, EVENTS);
  return [
    ASKED,
    ...Array.from({ length: before }, (_, n) => list(n + 1)).flat(),
    { id: "between", role: "assistant", content: BETWEEN },
    ...Array.from({ length: after }, (_, n) => list(before + n + 1)).flat(),
    {
      id: "answer",
      role: "assistant",
      content: "You have a design review on Tuesday.",
    },
  ];
}

for (const [shape, before, after] of [
  ["a call on a line of its own", 1, 1],
  ["a list of calls", 2, 2],
] as const)
  test(`once the turn is folded, what the Bot said between app steps is inside the line, between them, in order: ${shape} each side`, async () => {
    const view = render(transcript(splitTurn(before, after), false));
    const fold = await waitFor(() => {
      const found = view.container.querySelector<HTMLDetailsElement>(
        '[data-slot="worked-for"] details',
      );
      if (!found) throw new Error("Expected the turn's steps folded");
      return found;
    });
    fireEvent.click(fold.querySelector("summary") as HTMLElement);
    // The apps added here are in: the line draws Google Calendar's own logo.
    await waitFor(() =>
      expect(fold.querySelector("summary img")?.getAttribute("src")).toBe(
        APP.logo,
      ),
    );

    // The line names the one app its logo shows, beside the logo and before what was done, which
    // carries on from the name in lower case: "Google Calendar  worked through 2 steps".
    const label = within(
      fold.querySelector("summary") as HTMLElement,
    ).getByText(`worked through ${before + after} steps`);
    const named = label.previousElementSibling;
    expect(named?.textContent).toBe(APP.title);
    expect(
      named?.previousElementSibling?.querySelector("img")?.getAttribute("src"),
    ).toBe(APP.logo);
    expect(label.nextElementSibling).toBeNull();

    // Each call is a row of its own, drawn alike, a lone call included: what was done, beside its
    // app's logo.
    const lines = within(fold)
      .getAllByText("List events")
      .map((label) => label.parentElement as Element);
    expect(lines).toHaveLength(before + after);
    for (const line of lines) {
      expect(line.textContent).toBe("List events");
      expect(markOf(line).name).toBe(APP.title);
      expect(line.closest('ol[aria-label="Tool steps"]')).not.toBeNull();
    }

    // The Bot's words fold with the steps they came between, and still split them: the rows before
    // the words, the words, then the rows after, none drawn up across them.
    const words = within(fold).getByText(BETWEEN);
    expect(words.closest('[data-slot="worked-for"]')).not.toBeNull();
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const lastBefore = lines[before - 1];
    const firstAfter = lines[before];
    if (!lastBefore || !firstAfter) throw new Error("Expected rows each side");
    expect(follows(lastBefore, words)).toBe(true);
    expect(follows(words, firstAfter)).toBe(true);
    expect(firstAfter.closest('[class*="-mt-"]')).toBeNull();
  });

test("a turn's line on several apps names none after what it did, and each logo names its app on hover", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        { id: "between", role: "assistant", content: BETWEEN },
        ...call(
          "mail-1",
          "mcp__gmail__fetch_emails",
          { query: "is:unread" },
          '{"messages":[]}',
        ),
        {
          id: "answer",
          role: "assistant",
          content: "You have a design review on Tuesday.",
        },
      ],
      false,
    ),
  );
  const summary = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      '[data-slot="worked-for"] summary',
    );
    if (!found) throw new Error("Expected the turn's steps folded");
    return found;
  });
  await waitFor(() =>
    expect(
      [...summary.querySelectorAll('[role="img"]')].map((mark) =>
        mark.getAttribute("aria-label"),
      ),
    ).toEqual([APP.title, "Gmail"]),
  );
  // Two apps: no one app to name; each logo names its own.
  const label = within(summary).getByText("Worked through 2 steps");
  expect(
    label.previousElementSibling?.querySelector('[role="img"]'),
  ).not.toBeNull();
  expect(label.nextElementSibling).toBeNull();
  expect(view.queryByText("Gmail")).toBeNull();
  const gmail = summary.querySelector(
    '[role="img"][aria-label="Gmail"]',
  ) as HTMLElement;
  fireEvent.pointerEnter(gmail, { pointerType: "mouse" });
  fireEvent.mouseEnter(gmail);
  fireEvent.pointerMove(gmail, { pointerType: "mouse" });
  fireEvent.mouseMove(gmail);
  expect(await view.findByText("Gmail", {}, { timeout: 3000 })).toBeTruthy();
});

test("a turn that also took a step on no app is still its one app's line, and the step on no app is one more row in its list", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        // Given nothing and answered with nothing: a step that opens to nothing.
        ...call("search", "search_tools", {}, ""),
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        {
          id: "answer",
          role: "assistant",
          content: "You have a design review on Tuesday.",
        },
      ],
      false,
    ),
  );
  const fold = await waitFor(() => {
    const found = view.container.querySelector<HTMLDetailsElement>(
      '[data-slot="worked-for"] details',
    );
    if (!found) throw new Error("Expected the turn's steps folded");
    return found;
  });
  const summary = fold.querySelector("summary") as HTMLElement;
  await waitFor(() =>
    expect(
      within(summary).getByText("worked through 2 steps").previousElementSibling
        ?.textContent,
    ).toBe(APP.title),
  );
  fireEvent.click(summary);
  const listed = within(fold).getByText("List events").parentElement as Element;
  expect(said(listed)).toBe("List events");
  expect(markOf(listed).name).toBe(APP.title);
  // "Looked for a tool" is one more entry in the same list as "List events", not a line of its own
  // in a gray circle: its wrench bare, where the logo is, and the chevron's room kept, since it
  // opens to nothing.
  const looked = within(fold)
    .getByText("Looked for a tool")
    .closest("li") as Element;
  const list = listed.closest('ol[aria-label="Tool steps"]');
  expect(list).not.toBeNull();
  expect(looked.closest('ol[aria-label="Tool steps"]')).toBe(list);
  expect(looked.querySelector("summary")).toBeNull();
  expect(looked.className).toContain("pl-5");
  expect(looked.querySelector(".rounded-full")).toBeNull();
});

test("a line that names the step under way doesn't name it again under itself", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        // Still running, and on no app: the line names it, so nothing under the line repeats it.
        ...call("search", "search_tools", { query: "calendar" }),
      ],
      true,
    ),
  );
  const line = await view.findByText("Looking for a tool…");
  expect(line.closest(".tool-line-running")).not.toBeNull();
  // Said on the line, and not again under it: its step is inside the closed line, out of sight.
  expect(view.queryByRole("list", { name: "Working now" })).toBeNull();
  expect((line.closest("details") as HTMLDetailsElement).open).toBe(false);
});

for (const [what, steps, mark] of [
  [
    "a step on an app",
    call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
    APP.title,
  ],
  [
    "a step on no app",
    call("search", "search_tools", { query: "calendar" }, "[]"),
    undefined,
  ],
] as const)
  test(`between steps, the last line says "Thinking" itself, with no line of its own under it: ${what}`, async () => {
    const view = render(transcript([ASKED, ...steps], true));
    const thinking = await view.findByText("Thinking");
    // One "Thinking", and it is the line's: its mark kept beside it, shimmering.
    expect(view.getAllByText("Thinking")).toHaveLength(1);
    expect(thinking.closest(".tool-line-running")).not.toBeNull();
    const row = thinking.parentElement as HTMLElement;
    if (mark) expect(markOf(row).name).toBe(mark);
    else expect(row.querySelector("svg")).not.toBeNull();
    // Once the Bot speaks, the line says what was done again.
    view.rerender(
      transcript(
        [ASKED, ...steps, { id: "said", role: "assistant", content: "Done." }],
        true,
      ),
    );
    await waitFor(() => expect(view.queryByText("Thinking")).toBeNull());
  });

test("a running line is not drawn anew when what is under way beneath it comes and goes, so its logos keep their hover", async () => {
  const line = (live: boolean) => (
    <ToolLine
      icon={<span aria-label={APP.title} role="img" />}
      label="Running a command…"
      live={live ? <span>python3 save_csv.py</span> : undefined}
      running
    >
      <span>rows</span>
    </ToolLine>
  );
  const view = render(line(true));
  const summary = view.getByText("Running a command…").closest("summary");
  const logo = summary?.querySelector('[role="img"]');
  expect(view.getByText("python3 save_csv.py")).toBeTruthy();

  // Nothing under way beneath it any more: the same line, the same logo, not drawn anew.
  view.rerender(line(false));
  expect(view.queryByText("python3 save_csv.py")).toBeNull();
  expect(view.getByText("Running a command…").closest("summary")).toBe(summary);
  expect(logo?.isConnected).toBe(true);

  // And back again.
  view.rerender(line(true));
  expect(view.getByText("Running a command…").closest("summary")).toBe(summary);
});
