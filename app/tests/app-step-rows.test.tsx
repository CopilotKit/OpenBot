import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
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
 * So each step is one row saying what was done, the same row running or done, listed as the steps
 * happen and never folded into a line of their own (a conversation's turn never folds: see
 * `NO_TURN_WORK`). Each row draws its app's logo, which names the app on hover and to a screen
 * reader, and a run of steps on one app writes the app's name once, on its first row.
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

/** The rows of the turn's steps, in order, leaving out "Thinking" where the next step will go. */
function rowsOf(view: ReturnType<typeof render>): Element[] {
  return view
    .getAllByRole("list", { name: "Tool steps" })
    .flatMap((list) => [...list.querySelectorAll(":scope > li")])
    .filter((row) => !row.querySelector('[role="status"]'));
}

/** A row's line: its mark, what it is about and what was done, without the chevron. */
function lineOf(row: Element): Element {
  return (row.querySelector("summary > span:last-child") ??
    row.firstElementChild) as Element;
}

test("a run of one app's steps is listed as it happens, one row per step, its app named once", async () => {
  const view = render(transcript(turn(false), true));

  // Never a line that folds them: each step is a row from the first.
  await view.findAllByText("List events");
  expect(view.queryByText("Using Google Calendar…")).toBeNull();
  const rows = rowsOf(view);
  expect(rows).toHaveLength(3);
  const [listed, partRead, running] = rows.map(lineOf);
  if (!listed || !partRead || !running) throw new Error("Expected 3 lines");

  // The app by its name on the run's first row; what was done, finished or running, on every row.
  expect(said(listed)).toBe("Google CalendarList events");
  expect(said(partRead)).toBe(
    "Read the next part of an answerList events, part 2 of 3",
  );
  expect(said(running)).toBe("List eventsIn progress");
  // Every row draws its app's logo, which names the app.
  await waitFor(() =>
    expect(rows.map(lineOf).map((line) => markOf(line))).toEqual([
      { name: APP.title, logo: APP.logo },
      { name: APP.title, logo: APP.logo },
      { name: APP.title, logo: APP.logo },
    ]),
  );

  // One shape: the same parts in the same order, running or done; only the running label shimmers,
  // and "In progress" is said to a screen reader, which hears no shimmer.
  const done = shapeOf(partRead);
  const { parts: _parts, ...drawn } = shapeOf(running);
  expect(drawn).toEqual({ tag: done.tag, classes: done.classes });
  expect(running.querySelector(".tool-line-running")?.textContent).toBe(
    "List events",
  );
  expect(running.querySelector(".sr-only")?.textContent).toBe("In progress");
  expect(listed.querySelector(".tool-line-running")).toBeNull();
  expect(view.getByRole("list", { name: "Tool steps" }).className).toContain(
    "text-sm",
  );

  // The app's key is never shown as its name.
  expect(view.container.textContent).not.toContain("Googlecalendar");
  expect(view.container.textContent).not.toContain("googlecalendar");
});

test("answered, its steps stop running and nothing else changes", async () => {
  const view = render(transcript(turn(false), true));
  await view.findAllByText("List events");
  const before = rowsOf(view);
  const shape = shapeOf(lineOf(before[2] as Element));

  view.rerender(transcript(turn(true), true));
  await waitFor(() =>
    expect(
      rowsOf(view).some((row) => row.querySelector(".tool-line-running")),
    ).toBe(false),
  );
  // The very rows that were there, the last one less its running.
  const after = rowsOf(view);
  expect(after).toEqual(before);
  for (const [at, row] of after.entries())
    expect(row).toBe(before[at] as Element);
  const last = lineOf(after[2] as Element);
  expect(said(last)).toBe("List events");
  expect(shapeOf(last)).toEqual({ ...shape, parts: shape.parts.slice(0, -1) });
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
      ],
      true,
    ),
  );
  await view.findByText("Fetch emails");
  const lines = rowsOf(view).map(lineOf);
  // Each app's first row names it, beside its logo.
  expect(lines.map(said)).toEqual([
    "Google CalendarList events",
    "GmailFetch emails",
  ]);
  await waitFor(() =>
    expect(lines.map((line) => markOf(line))).toEqual([
      { name: APP.title, logo: APP.logo },
      expect.objectContaining({ name: "Gmail" }),
    ]),
  );
});

test("resting the pointer on an app's logo names the app", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        ...call("list-2", LIST_EVENTS, { timeMin: "2026-12-08" }),
      ],
      true,
    ),
  );
  // The second row on the app writes no name: its logo is what names it.
  await view.findAllByText("List events");
  const second = lineOf(rowsOf(view)[1] as Element);
  expect(said(second)).toBe("List eventsIn progress");
  const mark = await waitFor(() => {
    const found = second.querySelector<HTMLElement>(
      '[role="img"][aria-label="Google Calendar"]',
    );
    if (!found) throw new Error("Expected the app's logo");
    return found;
  });
  expect(view.getAllByText("Google Calendar")).toHaveLength(1);
  fireEvent.pointerEnter(mark, { pointerType: "mouse" });
  fireEvent.mouseEnter(mark);
  fireEvent.pointerMove(mark, { pointerType: "mouse" });
  fireEvent.mouseMove(mark);
  await waitFor(
    () => expect(view.getAllByText("Google Calendar")).toHaveLength(2),
    { timeout: 3000 },
  );
});

test("an app's call on its own reads the same way, running or done", async () => {
  const one = (answered: boolean) => [
    ASKED,
    ...call(
      "list-1",
      LIST_EVENTS,
      { timeMin: "2026-12-01" },
      answered ? EVENTS : undefined,
    ),
  ];
  const view = render(transcript(one(false), true));
  const line = (await view.findByText("List events"))
    .parentElement as HTMLElement;
  await waitFor(() => expect(markOf(line).logo).toBe(APP.logo));
  // A row like any run's: the app's logo, naming the app; the app; the action, shimmering; and
  // "In progress" for a screen reader.
  expect(markOf(line).name).toBe(APP.title);
  expect(said(line)).toBe("Google CalendarList eventsIn progress");
  expect(
    view.getByText("List events").classList.contains("tool-line-running"),
  ).toBe(true);
  expect(line.querySelector(".sr-only")?.textContent).toBe("In progress");
  expect(view.container.textContent).not.toContain("Googlecalendar");

  view.rerender(transcript(one(true), true));
  await waitFor(() =>
    expect(
      view.getByText("List events").classList.contains("tool-line-running"),
    ).toBe(false),
  );
  const done = view.getByText("List events").parentElement;
  expect(said(done as Element)).toBe("Google CalendarList events");
  // Drawn as it was while running, less the running.
  expect(done?.className).toBe(line.className);
});

test("every row keeps the chevron's room, so a row that doesn't open lines up with those that do", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        // Given nothing and answered with nothing: nothing to open to.
        ...call("calendars", "mcp__googlecalendar__list_calendars", {}, ""),
      ],
      true,
    ),
  );
  await view.findByText("List events");
  const rows = rowsOf(view);
  expect(rows).toHaveLength(2);
  const [opens, doesnt] = rows;
  expect(opens?.querySelector("summary")).not.toBeNull();
  expect(doesnt?.querySelector("summary")).toBeNull();
  // The chevron is 14px and 6px from what follows it: the row without one is drawn 20px in.
  expect(doesnt?.className).toContain("pl-5");
  expect(opens?.className).not.toContain("pl-5");
});

const BETWEEN = "I found the design review. I'm checking next week too.";
const ANSWER = "You have a design review on Tuesday.";

test("app steps the Bot spoke between stay on each side of its words, which are muted", async () => {
  const list = (n: number) =>
    call(`list-${n}`, LIST_EVENTS, { timeMin: `2026-12-0${n}` }, EVENTS);
  const view = render(
    transcript(
      [
        ASKED,
        ...list(1),
        ...list(2),
        { id: "between", role: "assistant", content: BETWEEN },
        ...list(3),
        { id: "answer", role: "assistant", content: ANSWER },
      ],
      false,
    ),
  );
  await view.findByText(ANSWER);
  // Nothing folds: two runs, in the order they happened, each naming its app on its first row.
  expect(view.container.querySelector('[data-slot="worked-for"]')).toBeNull();
  const runs = view.getAllByRole("list", { name: "Tool steps" });
  expect(runs).toHaveLength(2);
  expect(
    runs.map((run) =>
      [...run.querySelectorAll(":scope > li")].map((row) => said(lineOf(row))),
    ),
  ).toEqual([
    ["Google CalendarList events", "List events"],
    ["Google CalendarList events"],
  ]);
  const words = view.getByText(BETWEEN);
  const [first, second] = runs;
  if (!first || !second) throw new Error("Expected two runs");
  expect(
    first.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    words.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // What it said on the way is muted; its answer is not.
  const bubble = (text: string) =>
    view.getByText(text).closest('[data-slot="bubble-content"]')?.className;
  expect(bubble(BETWEEN)).toContain("text-muted-foreground");
  expect(bubble(ANSWER)).not.toContain("text-muted-foreground");
});

test("a step on no app is a row of the same shape, its words where an app step's are", async () => {
  const view = render(
    transcript(
      [
        ASKED,
        // Given nothing and answered with nothing: a step that opens to nothing.
        ...call("search", "search_tools", {}, ""),
        ...call("list-1", LIST_EVENTS, { timeMin: "2026-12-01" }, EVENTS),
        { id: "answer", role: "assistant", content: ANSWER },
      ],
      false,
    ),
  );
  await view.findByText(ANSWER);
  const looked = view.getByText("Looked for a tool").closest("li") as Element;
  const listed = view.getByText("List events").closest("li") as Element;
  // "List events" opens: its chevron, then its logo. "Looked for a tool" doesn't: the chevron's
  // room (20px), then its wrench. Their marks, and their words, start at the same place.
  expect(listed.querySelector("summary")).not.toBeNull();
  expect(looked.querySelector("summary")).toBeNull();
  expect(looked.className).toContain("pl-5");
  expect(said(lineOf(listed))).toBe("Google CalendarList events");

  // ONE MORE ENTRY IN THE LIST (Atai: "it should just be one more entry in the list with its own
  // icon… no weird spacing"). The same list as the app's step, so the same gap to it; its line drawn
  // with the same classes, so the same size, tone and height; and its wrench a bare 16px icon
  // straight in that line, where an app step has its logo, not set in a tile of its own.
  expect(looked.parentElement).toBe(listed.parentElement);
  expect(lineOf(looked).className).toBe(lineOf(listed).className);
  const wrench = looked.querySelector("svg") as SVGElement;
  expect(wrench.getAttribute("class")).toContain("size-4");
  expect(wrench.parentElement).toBe(lineOf(looked) as HTMLElement);
  expect(looked.querySelector('[class*="rounded-full"]')).toBeNull();
});
