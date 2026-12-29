import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * What the folded line over a Bot's steps counts, as the conversation draws it.
 *
 * FOUND ON STAGING (16 Dec). A Bot read a file that wasn't there, made it and read it back, and its
 * line said "Read 2 files and saved a file": only one read worked, and the miss, which the turn got
 * past, was named nowhere on the line. Claude Code counts what it tried and always says beside the
 * count how many didn't work ("Read 3 files · 1 failed"). So the line counts a step that didn't
 * happen only while it names it beside the count as an issue; one the turn got past, or one that
 * was held and never ran, is not counted.
 *
 * Read the way a reopened conversation is (the history store's own dialect, through
 * `readableTurns`), and drawn twice from scratch, as a reload draws it. Keyed on the tools' answers
 * alone, so a connected AG-UI Bot's steps are read exactly as a built-in Bot's are. The server is
 * faked at the HTTP boundary only.
 */

const server = setupServer(
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  forgetOpenedLines();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

let made = 0;
function step(name: string, args: unknown, answer: unknown): unknown[] {
  made += 1;
  const id = `call_${made}`;
  return [
    {
      id: `a_${made}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id, name, args: JSON.stringify(args) }],
    },
    {
      id: `r_${made}`,
      role: "tool",
      toolCallId: id,
      content: typeof answer === "string" ? answer : JSON.stringify(answer),
    },
  ];
}

const PATH = "notes/e2e-missing-file.txt";
const READ = (answer: unknown) =>
  step("computer_read_file", { path: PATH }, answer);
const SAVE = (answer: unknown) =>
  step(
    "computer_write_file",
    { path: PATH, content: "hello from e2e" },
    answer,
  );
const MISSING = { ok: false, error: `There's no file at ${PATH}.` };
const READ_BACK = { ok: true, content: "hello from e2e" };
const SAVED = { ok: true, path: PATH };
// The words a computer step is refused in, as staging drew them "Blocked".
const NOT_RUN =
  "Not run: an earlier step in this task was refused, so OpenBot stopped this one.";
const HELD =
  "Held for a check, nothing was sent or saved: the note names a figure the Bot didn't read.";

function turn(steps: unknown[][], done: string): unknown[] {
  return [
    {
      id: "u1",
      role: "user",
      content: `On your computer, read ${PATH}. If it doesn't exist, create it, then read it.`,
    },
    ...steps.flat(),
    { id: "done", role: "assistant", content: done },
  ];
}

function draw(stored: unknown[]) {
  const { messages, unreadable } = readableTurns(stored);
  expect(unreadable).toBe(0);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <CopilotKitProvider>
        <ComputerTools />
        <ChatTranscript busy={false} messages={messages} restoring={false} />
      </CopilotKitProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The folded line of steps: what it says, and the issues it names beside that. */
async function foldedLine(stored: unknown[], done: string) {
  const view = draw(stored);
  await view.findByText(done);
  const summaries = [
    ...view.container.querySelectorAll("details.tool-line > summary"),
  ];
  expect(summaries).toHaveLength(1);
  const summary = summaries[0] as HTMLElement;
  const issues = summary.textContent?.match(/(\d+) issues?/)?.[1];
  return {
    view,
    summary,
    says: summary.textContent ?? "",
    issues: issues ? Number(issues) : 0,
  };
}

/** How many files the line says were read, and how many saved. */
function counts(says: string) {
  const number = (word: string) => (word === "a" ? 1 : Number(word));
  const read = says.match(/read (\d+) files?/i)?.[1];
  const saved = says.match(/saved (a|\d+) files?/i)?.[1];
  return {
    read: read ? number(read) : 0,
    saved: saved ? number(saved) : 0,
  };
}

const DONE = "The file didn't exist, so I created it and read it back.";

test("a read that missed, the file saved and read again: the line counts the one read that worked, and opened it still lists the miss", async () => {
  for (let pass = 0; pass < 2; pass += 1) {
    const stored = turn([READ(MISSING), SAVE(SAVED), READ(READ_BACK)], DONE);
    const line = await foldedLine(stored, DONE);
    expect(counts(line.says)).toEqual({ read: 1, saved: 1 });
    // The turn got past the miss, so the line names no issue either.
    expect(line.issues).toBe(0);
    fireEvent.click(line.summary);
    const steps = within(
      await line.view.findByRole("list", { name: "Tool steps" }),
    );
    expect(steps.getAllByRole("listitem")).toHaveLength(3);
    expect(steps.getAllByText("Didn't work")).toHaveLength(1);
    cleanup();
    forgetOpenedLines();
  }
});

test("a save that was blocked, then made again and saved: one file saved, no issue", async () => {
  const stored = turn([READ(READ_BACK), SAVE(NOT_RUN), SAVE(SAVED)], DONE);
  const line = await foldedLine(stored, DONE);
  expect(counts(line.says)).toEqual({ read: 1, saved: 1 });
  expect(line.issues).toBe(0);
});

test("a save held for a check never ran: the line doesn't count it, and it is not an issue", async () => {
  const HELD_DONE = "I read the file and held the save for a check.";
  const stored = turn([READ(READ_BACK), SAVE(HELD)], HELD_DONE);
  const line = await foldedLine(stored, HELD_DONE);
  expect(counts(line.says)).toEqual({ read: 1, saved: 0 });
  expect(line.issues).toBe(0);
});

test("steps the Bot stopped at are counted only with the issues named beside them, as Claude Code says 'Read 2 files · 2 failed'", async () => {
  const GAVE_UP = "I couldn't read or save the file.";
  const stored = turn([READ(MISSING), SAVE(NOT_RUN)], GAVE_UP);
  const line = await foldedLine(stored, GAVE_UP);
  expect(counts(line.says)).toEqual({ read: 1, saved: 1 });
  expect(line.issues).toBe(2);
});
