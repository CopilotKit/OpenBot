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
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * An app's steps are drawn one way, running or done, and say their app by its logo.
 *
 * Reported from the web app, on a Bot listing a person's events: three Google Calendar steps in a
 * row, drawn three ways. The two finished ones read "List events" beside "Googlecalendar", the app's
 * key, while the one still running sat in a box of its own, the app first, "Google Calendar · List
 * events", with a spinner. The box said nothing the row does not: the action, the app, and that it
 * was still going.
 *
 * So in a conversation each step is a row of its turn's line (`TurnLine`), which says "Using Google
 * Calendar…" while a step runs and "Google Calendar  Worked through 3 steps" once the turn is done:
 * one row saying what was done, the same row running or done, drawing its app's logo from its first
 * frame, which names the app on hover and to a screen reader.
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

/** The turn's line (`TurnLine`). */
function turnLine(view: ReturnType<typeof render>): HTMLDetailsElement {
  const line = view.container.querySelector<HTMLDetailsElement>(
    'details[data-slot="turn-line"]',
  );
  if (!line) throw new Error("Expected the turn's line");
  return line;
}

/** A row's line: its mark, what was done, and its status. */
function rowLines(view: ReturnType<typeof render>): Element[] {
  return [
    ...view
      .getByRole("list", { name: "Tool steps" })
      .querySelectorAll(":scope > li"),
  ].map((row) => row.querySelector("summary > span:last-child") as Element);
}

test("while a step runs, the turn's line says which app it is using, and each step is a row under it with the app's logo", async () => {
  const view = render(transcript(turn(false), true));

  // The turn's line, by the app's name, shimmering, open: the steps are in view.
  await waitFor(() =>
    expect(said(turnLine(view).querySelector("summary") as Element)).toContain(
      "Using Google Calendar…",
    ),
  );
  expect(
    turnLine(view).querySelector("summary .tool-line-running"),
  ).not.toBeNull();
  const steps = view.getByRole("list", { name: "Tool steps" });
  const lines = rowLines(view);
  expect(lines).toHaveLength(3);
  const [listed, partRead, running] = lines;
  if (!listed || !partRead || !running) throw new Error("Expected 3 lines");

  // What was done, finished or running; the app is the logo every row draws from its first frame.
  expect(said(listed)).toBe("List events");
  expect(said(partRead)).toBe(
    "Read the next part of an answerList events, part 2 of 3",
  );
  expect(said(running)).toBe("List eventsIn progress");
  await waitFor(() =>
    expect(markOf(listed)).toEqual({ name: APP.title, logo: APP.logo }),
  );
  expect(markOf(running).name).toBe(APP.title);

  // One shape: no box, no app before the action, the same parts in the same order.
  const done = shapeOf(listed);
  expect(shapeOf(running)).toEqual({ ...done, parts: [...done.parts, "SPAN"] });
  // Only its running says it is running: the label shimmers, and "In progress" where a status goes.
  expect(running.querySelector(".tool-line-running")?.textContent).toBe(
    "List events",
  );
  expect(listed.querySelector(".tool-line-running")).toBeNull();
  // Its rows are drawn at the size every list of steps is.
  expect(steps.className).toContain("text-sm");

  // The app's key is never shown as its name.
  expect(view.container.textContent).not.toContain("Googlecalendar");
  expect(view.container.textContent).not.toContain("googlecalendar");
});

test("answered, a step stops running and nothing else about its row changes", async () => {
  const view = render(transcript(turn(false), true));
  await waitFor(() => expect(rowLines(view)).toHaveLength(3));
  const before = shapeOf(rowLines(view)[2] as Element);

  view.rerender(transcript(turn(true), true));
  await waitFor(() =>
    expect(said(turnLine(view).querySelector("summary") as Element)).toContain(
      "Thinking…",
    ),
  );
  const steps = view.getByRole("list", { name: "Tool steps" });
  expect(steps.querySelector(".tool-line-running")).toBeNull();
  const last = rowLines(view)[2] as Element;
  expect(said(last)).toBe("List events");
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
      ],
      true,
    ),
  );
  await waitFor(() => expect(rowLines(view)).toHaveLength(2));
  const lines = rowLines(view);
  expect(lines.map(said)).toEqual(["List events", "Fetch emails"]);
  await waitFor(() =>
    expect(lines.map((line) => markOf(line))).toEqual([
      { name: APP.title, logo: APP.logo },
      expect.objectContaining({ name: "Gmail" }),
    ]),
  );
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

test("an app's lone call is a row of the turn's line, the same row running or done", async () => {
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
  await waitFor(() => expect(rowLines(view)).toHaveLength(1));
  const line = rowLines(view)[0] as Element;
  await waitFor(() => expect(markOf(line).logo).toBe(APP.logo));
  // The app's logo, naming the app; the action, shimmering; and "In progress" where a status goes.
  expect(markOf(line).name).toBe(APP.title);
  expect(said(line)).toBe("List eventsIn progress");
  expect(line.querySelector(".tool-line-running")?.textContent).toBe(
    "List events",
  );
  expect(view.container.textContent).not.toContain("Googlecalendar");
  const whileRunning = shapeOf(line);

  view.rerender(transcript(one(true), true));
  await waitFor(() =>
    expect(
      view
        .getByRole("list", { name: "Tool steps" })
        .querySelector(".tool-line-running"),
    ).toBeNull(),
  );
  const done = rowLines(view)[0] as Element;
  expect(said(done)).toBe("List events");
  // Drawn as it was while running, less the running.
  expect(shapeOf(done)).toEqual({
    ...whileRunning,
    parts: whileRunning.parts.slice(0, -1),
  });
});

test("every row of a turn's line keeps the chevron's room, whether it opens or not, so the rows line up", async () => {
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
  await waitFor(() => expect(rowLines(view)).toHaveLength(2));
  const rows = [
    ...view
      .getByRole("list", { name: "Tool steps" })
      .querySelectorAll(":scope > li"),
  ];
  const [opens, doesnt] = rows;
  expect(opens?.querySelector("summary")).not.toBeNull();
  expect(doesnt?.querySelector("summary")).toBeNull();
  // The chevron is 14px and 6px from what follows it: the row without one is drawn 20px in.
  expect(doesnt?.className).toContain("pl-5");
  expect(opens?.className).not.toContain("pl-5");
});

const BETWEEN = "I found the design review. I'm checking next week too.";

test("app steps the Bot spoke between are rows of the turn's one line, its words between them, in order", async () => {
  const list = (n: number) =>
    call(`list-${n}`, LIST_EVENTS, { timeMin: `2026-12-0${n}` }, EVENTS);
  const view = render(
    transcript(
      [
        ASKED,
        ...list(1),
        { id: "between", role: "assistant", content: BETWEEN },
        ...list(2),
        ...list(3),
        {
          id: "answer",
          role: "assistant",
          content: "You have a design review on Tuesday.",
        },
      ],
      false,
    ),
  );
  const line = await waitFor(() => turnLine(view));
  const summary = line.querySelector("summary") as HTMLElement;
  // Read back, folded, naming the one app its logo shows, before what was done.
  expect(line.open).toBe(false);
  const label = await waitFor(() =>
    within(summary).getByText("Worked through 3 steps"),
  );
  await waitFor(() =>
    expect(label.previousElementSibling?.textContent).toBe(APP.title),
  );
  // The answer is under it, not in it.
  expect(
    view.getByText("You have a design review on Tuesday.").closest("details"),
  ).toBeNull();

  // Opened: each call a row, the Bot's words where it said them.
  fireEvent.click(summary);
  const said = line.textContent ?? "";
  expect(said.indexOf("List events")).toBeLessThan(said.indexOf(BETWEEN));
  expect(said.lastIndexOf("List events")).toBeGreaterThan(
    said.indexOf(BETWEEN),
  );
  expect(within(line).getAllByText("List events")).toHaveLength(3);
  expect(view.getByText(BETWEEN).closest("details")).toBe(line);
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
  const summary = await waitFor(
    () => turnLine(view).querySelector("summary") as HTMLElement,
  );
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

test("a turn that also took a step on no app is still its one app's line, and every row keeps its mark on one grid", async () => {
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
  const line = await waitFor(() => turnLine(view));
  const summary = line.querySelector("summary") as HTMLElement;
  await waitFor(() =>
    expect(
      within(summary).getByText("Worked through 2 steps").previousElementSibling
        ?.textContent,
    ).toBe(APP.title),
  );
  fireEvent.click(summary);
  const listed = within(line).getByText("List events").parentElement as Element;
  expect(said(listed)).toBe("List events");
  // Its own logo, as it had while it ran: no row's mark comes or goes as the turn ends.
  expect(markOf(listed).name).toBe(APP.title);
  // The step on no app keeps the chevron's room, and its wrench is bare, as the rows' marks are.
  const looked = within(line)
    .getByText("Looked for a tool")
    .closest("li, [data-slot='tool-line'], details") as Element;
  expect(looked.querySelector("summary")).toBeNull();
  expect(looked.className).toContain("pl-5");
  expect(looked.querySelector(".rounded-full")).toBeNull();
});
