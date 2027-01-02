import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SEND_FILE_TOOL } from "@openbot/shared/send-file";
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
import { ActiveBotProvider, useActiveBot } from "@/lib/copilot/active-bot";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { onComputerActivity } from "@/lib/copilot/computer-activity";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { recorded } from "./coding-tools.fixture";
import { openWorkedFor } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's work is folded in the conversation, and its answer is not.
 *
 * Reported from OpenBot Cloud: asked for the day's top five articles on a news site, a Bot ran one
 * `curl` piped into Python, and the conversation drew the command and every line it printed in a
 * terminal card the height of the window, so the five articles the person asked for sat below a
 * screen of raw output. Every step a Bot takes (a command, a file it wrote or changed, its plan, a
 * search) is now one line saying what was done, which the person opens if they want the detail.
 * What the person must see stays in view: the reply, and what the Bot hands them, such as a file.
 *
 * Drawn by the real transcript, through the renderers the app registers, from a conversation as a
 * reload or a replay has it: the calls and their stored answers.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Each line asks whether OpenBot is waiting on the person about its call; nothing is.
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
      const approvals = approvalInboxResponse(url.pathname, { requests: [] });
      if (approvals) return approvals;
      // The file the Bot sent is still there.
      if (url.pathname.includes("/attachments/"))
        return new Response(null, { status: 200 });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  forgetOpenedLines();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** What the Bot ran in the report, and the start of what it printed: a screen of it. */
const COMMAND =
  'curl -s "https://dev.to/api/articles?top=1&per_page=5" | python3 -c "import json,sys; [print(i, a[\'title\']) for i, a in enumerate(json.load(sys.stdin), 1)]"';
const PRINTED = Array.from(
  { length: 30 },
  (_, line) => `${line + 1} An article title | https://dev.to/a/${line + 1}`,
).join("\n");
const ANSWER = "Here are today's top five articles on Dev.to.";

type Call = { id: string; name: string; args: unknown; result?: string };

/** A turn: the person asks, the Bot makes each call, then answers in words if it has. */
function conversation(calls: Call[], answer?: string): Message[] {
  return [
    { id: "u1", role: "user", content: "What are the top 5 articles today?" },
    ...calls.flatMap((call, index): Message[] => [
      {
        id: `a-${index}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: call.id,
            type: "function",
            function: {
              name: call.name,
              arguments:
                typeof call.args === "string"
                  ? call.args
                  : JSON.stringify(call.args),
            },
          },
        ],
      },
      ...(call.result === undefined
        ? []
        : [
            {
              id: `t-${index}`,
              role: "tool" as const,
              toolCallId: call.id,
              content: call.result,
            },
          ]),
    ]),
    ...(answer
      ? [{ id: "a-end", role: "assistant" as const, content: answer }]
      : []),
  ];
}

function transcript(messages: Message[], busy = false) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ComputerTools />
        <CodingTools />
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

const ranCommand = (id: string, result?: string): Call => ({
  id,
  name: "computer_run_command",
  args: { command: COMMAND },
  ...(result === undefined ? {} : { result }),
});

const PRINTED_RESULT = JSON.stringify({
  ok: true,
  exitCode: 0,
  stdout: PRINTED,
  stderr: "",
});

/**
 * The fold around a card, found by the card's own name, in the turn's "Worked for" line opened as a
 * person opens it (a finished turn's rows are drawn once it is). The card's own fold is left as it is.
 */
async function foldOf(
  view: ReturnType<typeof render>,
  card: string,
): Promise<HTMLDetailsElement> {
  const region = await waitFor(() => {
    openWorkedFor(view.container);
    return view.getByRole("region", { name: card });
  });
  const fold = region.closest("details");
  if (!fold) throw new Error(`"${card}" is drawn open in the conversation.`);
  return fold;
}

/** What the folded line says, read as a person would: the chevron is decoration. */
function lineOf(fold: HTMLDetailsElement): string {
  const summary = fold.querySelector("summary")?.cloneNode(true) as HTMLElement;
  for (const hidden of summary.querySelectorAll("[aria-hidden]"))
    hidden.remove();
  return summary.textContent ?? "";
}

test("regular chat folds finished app calls, and keeps every word the Bot said outside, in order", async () => {
  const [ask, ...steps] = conversation([
    {
      id: "notion-1",
      name: "mcp__notion__search_pages",
      args: { query: "Café sales" },
      result: JSON.stringify({ results: [] }),
    },
    {
      id: "notion-2",
      name: "mcp__notion__get_page",
      args: { page_id: "launch" },
      result: JSON.stringify({ title: "Launch checklist" }),
    },
  ]);
  if (!ask) throw new Error("Expected a user message");
  const messages: Message[] = [
    ask,
    { id: "before", role: "assistant", content: "Here are the figures." },
    ...steps,
    { id: "after", role: "assistant", content: "The busiest day was Tuesday." },
  ];
  const view = render(transcript([ask, ...steps.slice(0, 1)], true));
  // While the turn runs, its one line says what its steps are doing, closed, and a screen reader
  // hears it as it changes.
  expect(
    view.container
      .querySelector('[data-slot="worked-for"]')
      ?.getAttribute("data-running"),
  ).toBe("true");
  expect(view.container.querySelector('img[src*="notion.svg"]')).not.toBeNull();
  const label = view.getByText("Using Notion…");
  // The app is its logo on the line, which says its name (to a screen reader, and on hover).
  expect(
    within(label.closest("summary") as HTMLElement).getByRole("img", {
      name: "Notion",
    }),
  ).toBeTruthy();
  expect(label.getAttribute("role")).toBe("status");
  const line = label.closest("details");
  expect(line?.open).toBe(false);

  view.rerender(transcript([ask, ...steps.slice(0, 3)], true));
  // Two calls on Notion while the turn runs: the same line, shimmering, which opens to its steps.
  const using = await view.findByText("Using Notion…");
  expect(using.closest("details")).toBe(line);
  fireEvent.click(using);
  const liveSteps = view.getByRole("list", { name: "Tool steps" });
  expect(liveSteps.textContent).toContain("Get page");
  expect(view.getAllByText("Get page")).toHaveLength(1);

  view.rerender(transcript(messages));
  const fold = view.container.querySelector<HTMLDetailsElement>(
    '[data-slot="worked-for"] details',
  );
  // The line the person opened while the turn ran, left as they left it, now saying what was done.
  expect(fold).toBe(line);
  // After the one app's name, so in lower case: "Notion  worked through 2 steps".
  expect(fold?.querySelector("summary")?.textContent).toContain(
    "Notionworked through 2 steps",
  );
  expect(fold?.querySelector('summary img[src*="notion.svg"]')).not.toBeNull();
  if (!fold?.open)
    fireEvent.click(fold?.querySelector("summary") as HTMLElement);
  const completedSteps = view.getByRole("list", { name: "Tool steps" });
  expect(completedSteps.textContent).toContain("Search pages");
  expect(completedSteps.textContent).toContain("Get page");
  // What the Bot wrote stays in view, before and after the steps: only the steps fold (EA PX-01).
  const before = await view.findByText("Here are the figures.");
  const after = await view.findByText("The busiest day was Tuesday.");
  for (const said of [before, after]) {
    expect(said.closest('[data-slot="worked-for"]')).toBeNull();
    expect(said.closest("details")).toBeNull();
  }
  const follows = (a: Node, b: Node) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const stepsLine = fold as HTMLDetailsElement;
  expect(follows(before, stepsLine) && follows(stepsLine, after)).toBe(true);
});

test("a command the Bot ran is one line saying what ran, and opens to its terminal", async () => {
  const view = render(
    transcript(conversation([ranCommand("run-1", PRINTED_RESULT)], ANSWER)),
  );

  const fold = await foldOf(view, "Ran a command");
  expect(fold.open).toBe(false);
  expect(lineOf(fold)).toBe(`Ran a command${COMMAND}`);
  // The answer is in view, not behind anything.
  expect(view.getByText(ANSWER).closest("details")).toBeNull();

  // Opened, it is the terminal block as it always was: the command, the end of the output, the exit.
  fireEvent.click(fold.querySelector("summary") as HTMLElement);
  expect(fold.open).toBe(true);
  const block = view.getByRole("region", { name: "Ran a command" });
  expect(block.textContent).toContain(`$${COMMAND}`);
  expect(block.textContent).toContain("Exit 0");
  expect(block.textContent).toContain("30 An article title");
});

test("a line the person opened stays open when it is drawn again, and a reload folds it", async () => {
  const messages = conversation([ranCommand("run-2", PRINTED_RESULT)], ANSWER);
  const view = render(transcript(messages));
  const fold = await foldOf(view, "Ran a command");
  fireEvent.click(fold.querySelector("summary") as HTMLElement);
  expect(fold.open).toBe(true);

  // Drawn anew from nothing, as the SDK does when it replaces a renderer: still open.
  cleanup();
  const again = render(transcript(messages));
  expect((await foldOf(again, "Ran a command")).open).toBe(true);

  // A reload, or the conversation replayed another day: folded, as it was first drawn.
  cleanup();
  forgetOpenedLines();
  const reloaded = render(transcript(messages));
  expect((await foldOf(reloaded, "Ran a command")).open).toBe(false);
});

test("a command still running shimmers on its line, and goes still when it is done", async () => {
  const view = render(transcript(conversation([ranCommand("run-3")]), true));
  // The block is named by the same words as its line: under way, it is still running.
  const running = await foldOf(view, "Running a command");
  expect(running.open).toBe(false);
  // A screen reader, which hears no shimmer, is told it is under way.
  expect(lineOf(running)).toBe(`Running a command${COMMAND}In progress`);
  expect(
    running.querySelector("summary .tool-line-running")?.textContent,
  ).toContain("Running a command");

  view.rerender(
    transcript(conversation([ranCommand("run-3", PRINTED_RESULT)], ANSWER)),
  );
  const done = await foldOf(view, "Ran a command");
  expect(lineOf(done)).toBe(`Ran a command${COMMAND}`);
  expect(done.querySelector("summary .tool-line-running")).toBeNull();
});

test("a command that failed says so on its line, still folded", async () => {
  const view = render(
    transcript(
      conversation([
        ranCommand(
          "run-4",
          JSON.stringify({
            ok: true,
            exitCode: 2,
            stdout: "",
            stderr: "curl: (6) Could not resolve host: dev.to",
          }),
        ),
      ]),
    ),
  );
  const fold = await foldOf(view, "Ran a command");
  expect(fold.open).toBe(false);
  expect(lineOf(fold)).toBe(`Ran a command, exit 2${COMMAND}`);
});

test("a coding Bot's command, edits, new file and plan are each one folded line", async () => {
  const calls = [
    recorded.todoPlan,
    recorded.write,
    recorded.edit,
    recorded.run,
  ];
  const view = render(
    transcript(
      conversation(
        calls.map((call, index) => ({
          id: `code-${index}`,
          name: call.name,
          args: call.arguments,
          result: call.history,
        })),
        "greet.py prints its greeting.",
      ),
    ),
  );
  const lines = [
    [
      "Ran a command",
      "Ran a commandpython3 /private/tmp/claude-harness-run/work4/greet.py",
    ],
    ["Edited a file", "Edited a filegreet.py +1 −1"],
    ["Wrote a file", "Wrote a filegreet.py +38"],
  ];
  for (const [card, line] of lines) {
    const fold = await foldOf(view, card);
    expect(fold.open).toBe(false);
    expect(lineOf(fold)).toBe(line);
  }
  const plan = (await view.findByText("To-dos")).closest("details");
  expect(plan?.open).toBe(false);
  expect(lineOf(plan as HTMLDetailsElement)).toBe(
    "Updated the to-dos0 of 4 done",
  );
  expect(
    view.getByText("greet.py prints its greeting.").closest("details"),
  ).toBeNull();
});

test("a file the Bot sent the person stays in view beside its folded work", async () => {
  const view = render(
    transcript(
      conversation(
        [
          ranCommand("run-5", PRINTED_RESULT),
          {
            id: "send-1",
            name: SEND_FILE_TOOL,
            args: { path: "articles.csv" },
            result: JSON.stringify({
              ok: true,
              file: {
                attachmentId: "7f1c2a9e-0b5d-4c41-9a37-2f8e6d4b1c01",
                name: "articles.csv",
                mimeType: "text/csv",
                sizeBytes: 2048,
                url: "/api/attachments/7f1c2a9e-0b5d-4c41-9a37-2f8e6d4b1c01",
              },
            }),
          },
        ],
        ANSWER,
      ),
    ),
  );
  expect((await foldOf(view, "Ran a command")).open).toBe(false);
  const file = await view.findByRole("figure", {
    name: "File from the Bot: articles.csv",
  });
  expect(file.closest("details")).toBeNull();
});

/** Declares the conversation's Bot, as a conversation's screen does (`useActiveBot`). */
function DeclaresBot({ botId }: { botId: string }) {
  useActiveBot(botId);
  return null;
}

/*
 * SEEN IN THE NIGHTLY SOAK, 6 to 9 December: a tab following a turn of 1,700 steps crashed part way
 * through it. While the turn ran, its folded line drew every step beneath it, out of sight. A running
 * turn now draws its steps once its line is opened, as a finished one does; the one thing its rows
 * did while folded, opening the Computer on a step under way on the person's Windows computer, the
 * line does for them.
 */
test("a running turn draws none of its steps until its line is opened, and a Windows computer step under way still opens the Computer", async () => {
  const heard: string[] = [];
  const stop = onComputerActivity((activity) => heard.push(activity.botId));
  try {
    const reads = Array.from(
      { length: 40 },
      (_, at): Call => ({
        id: `read-${at}`,
        name: "mcp__notion__notion_get_page",
        args: { page: at },
        result: JSON.stringify({ title: `Page ${at}` }),
      }),
    );
    const view = render(
      <ActiveBotProvider>
        <DeclaresBot botId="desk-bot" />
        {transcript(
          conversation([
            ...reads,
            { id: "desk-1", name: "desktop_click", args: { x: 10, y: 20 } },
          ]),
          true,
        )}
      </ActiveBotProvider>,
    );
    await waitFor(() => expect(heard).toContain("desk-bot"));
    const work = view.container.querySelector('[data-slot="worked-for"]');
    expect(work?.getAttribute("data-running")).toBe("true");
    const line = work?.querySelector("details");
    expect(line?.open).toBe(false);
    // Folded while it runs: none of its 41 steps is on the page.
    expect(work?.querySelectorAll("li")).toHaveLength(0);
    // Opened, every one of them.
    fireEvent.click(line?.querySelector("summary") as HTMLElement);
    await waitFor(() =>
      expect(work?.querySelectorAll("li").length).toBeGreaterThanOrEqual(41),
    );
  } finally {
    stop();
  }
});
