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
 * An app's steps are drawn one way, running or done, under the app's name as it was added.
 *
 * Reported from the web app, on a Bot listing a person's events: three Google Calendar steps in a
 * row, drawn three ways. The two finished ones read "List events" beside "Googlecalendar", the app's
 * key, while the one still running sat in a box of its own, the app first, "Google Calendar · List
 * events", with a spinner. The box said nothing the row does not: the action, the app, and that it
 * was still going. So the app is named once, by the name the person added it under and beside its
 * logo, and its steps are listed under it, one row each, the same row whether it is running or done.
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

test("an app's step still running is drawn as its finished steps are, all under the app's name", async () => {
  const view = render(transcript(turn(false), true));

  // The steps under way are listed while the turn runs: the app once, its steps under it.
  const steps = await view.findByRole("list", { name: "Tool steps" });
  const run = await within(steps).findByRole("list", {
    name: "Steps on Google Calendar",
  });
  const lead = run.previousElementSibling as Element;
  expect(lead.textContent).toBe("Google Calendar");
  expect(lead.querySelector("img")?.getAttribute("src")).toBe(APP.logo);
  const rows = [...run.querySelectorAll(":scope > li")];
  expect(rows).toHaveLength(3);
  const lines = rows.map(
    (row) => row.querySelector("summary > span:last-child") as Element,
  );
  const [listed, partRead, running] = lines;
  if (!listed || !partRead || !running) throw new Error("Expected 3 lines");

  // Under its app, a step says what was done, finished or running, and not the app again.
  expect(listed.textContent).toBe("List events");
  expect(partRead.textContent).toBe(
    "Read the next part of an answerList events, part 2 of 3",
  );
  expect(running.textContent).toBe("List eventsIn progress");

  // One shape: no box, no app before the action, the same parts in the same order.
  const done = shapeOf(listed);
  expect(shapeOf(running)).toEqual({ ...done, parts: [...done.parts, "SPAN"] });
  // Only its running says it is running: the label shimmers, and "In progress" where a status goes.
  expect(running.querySelector(".tool-line-running")?.textContent).toBe(
    "List events",
  );
  expect(listed.querySelector(".tool-line-running")).toBeNull();
  // The app's logo is drawn once, beside its name: the rows under it draw none.
  for (const line of lines) expect(line.querySelector("img")).toBeNull();

  // The app's key is never shown as its name.
  expect(view.container.textContent).not.toContain("Googlecalendar");
  expect(view.container.textContent).not.toContain("googlecalendar");
});

test("answered, the step stops running and nothing else about it changes", async () => {
  const view = render(transcript(turn(false), true));
  const run = await view.findByRole("list", {
    name: "Steps on Google Calendar",
  });
  const before = shapeOf(
    run.querySelector(
      ":scope > li:last-child summary > span:last-child",
    ) as Element,
  );

  // Every step answered, the steps fold into one line, which names the app by its name too.
  view.rerender(transcript(turn(true), true));
  const fold = await view.findByText("Used Google Calendar");
  fireEvent.click(fold);
  // Opened, the steps sit under the line that names the app, which is not named again over them.
  const after = view.getByRole("list", { name: "Steps on Google Calendar" });
  expect(after.previousElementSibling).toBeNull();
  expect(view.queryByText("Google Calendar")).toBeNull();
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

test("an app's call on a line of its own reads the same way, running or done", async () => {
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
  // The app leads, by its name and beside its logo, and the call is the line under it.
  const lead = await view.findByText("Google Calendar");
  expect(lead.parentElement?.querySelector("img")?.getAttribute("src")).toBe(
    APP.logo,
  );
  expect(
    lead.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The action, and "In progress" for a screen reader, which hears no shimmer.
  expect(line.textContent).toBe("List eventsIn progress");
  expect(line.classList.contains("tool-line-running")).toBe(true);
  expect(line.querySelector(".sr-only")?.textContent).toBe("In progress");
  expect(view.container.textContent).not.toContain("Googlecalendar");

  view.rerender(transcript(one(true), true));
  await waitFor(() =>
    expect(
      view
        .getByText("List events")
        .parentElement?.classList.contains("tool-line-running"),
    ).toBe(false),
  );
  const done = view.getByText("List events").parentElement;
  expect(done?.textContent).toBe("List events");
  expect(view.getAllByText("Google Calendar")).toHaveLength(1);
  // Drawn as it was while running, less the running.
  const running = new Set(["tool-line-running", "tabular-nums"]);
  expect([...(done?.classList ?? [])]).toEqual(
    [...line.classList].filter((name) => !running.has(name)),
  );
});
