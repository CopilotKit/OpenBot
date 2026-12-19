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
import {
  DRAFTS_DONE,
  EMAIL_DONE,
  EMAIL_GAVE_UP,
  followUpTurn,
  outreachTurn,
} from "./recovered-step-issues.data";
import { settleReactWork } from "./settle-react-work";

/**
 * A step that didn't work and that the Bot got past in the same turn, as the conversation draws it.
 *
 * FOUND IN STAGING PARITY RUNS. A Bot looked a Gmail draft up by an id Gmail no longer knew, listed
 * the drafts and wrote the email; another was told to read its drafts from its workspace rather than
 * /tmp, and put them in the Google Doc it then made. Both turns ended with what was asked for, under
 * a line of work that said "1 issue", which the person read as something still wrong. A failure the
 * finished turn got past is no longer counted on the line; opened, the line still lists it, marked
 * "Didn't work" with its reason. A failure the Bot stopped at is still counted.
 *
 * Read the way a reopened conversation is: turns in the history store's own dialect, through
 * `readableTurns`, into the app's transcript with the renderers the app registers. The server is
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

function draw(stored: unknown[], busy = false) {
  const { messages, unreadable } = readableTurns(stored);
  expect(unreadable).toBe(0);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <CopilotKitProvider>
        <ComputerTools />
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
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

const ISSUES = /^\d+ issues?$/;

test("a Gmail lookup that missed, then listed the drafts and wrote the email: the line counts no issue, and opened it still shows the miss", async () => {
  // A reload draws from the stored thread, which is this same list: drawn twice, from scratch.
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(followUpTurn());
    expect(await view.findByText(EMAIL_DONE)).toBeTruthy();
    expect(view.queryByText(ISSUES)).toBeNull();
    // Opened, the miss is still a row of its own, marked, beside the list that made it good.
    fireEvent.click(view.getByText(/^Used /));
    const steps = within(await view.findByRole("list", { name: "Tool steps" }));
    expect(steps.getAllByText("Didn't work")).toHaveLength(1);
    expect(steps.getByText("Get draft")).toBeTruthy();
    expect(steps.getByText("List drafts")).toBeTruthy();
    cleanup();
    forgetOpenedLines();
  }
});

test("the same lookup that missed, when the Bot stopped there, is still counted as an issue", async () => {
  const view = draw(followUpTurn({ gotPast: false }));
  expect(await view.findByText(EMAIL_GAVE_UP)).toBeTruthy();
  expect(view.getByText("1 issue")).toBeTruthy();
});

test("a read that failed on its absolute path, made good by the Google Doc after the Bot's words: no issue on the line, the miss still listed", async () => {
  const view = draw(outreachTurn());
  expect(await view.findByText(DRAFTS_DONE)).toBeTruthy();
  expect(view.queryByText(ISSUES)).toBeNull();
  const line = view
    .getAllByText(/ran a command/i)
    .find((element) => element.textContent?.includes("Google Sheets"));
  if (!line) throw new Error("no line of work");
  // The miss the turn got past is not counted as a file read either (`countedSteps`).
  expect(line.textContent).not.toMatch(/read \d+ files?/i);
  fireEvent.click(line);
  const steps = within(await view.findByRole("list", { name: "Tool steps" }));
  expect(steps.getAllByText("Didn't work")).toHaveLength(1);
  expect(steps.getByText("/tmp/d.md")).toBeTruthy();
});

test("while the turn still runs, a miss is counted: what the Bot does next is not known yet", async () => {
  const view = draw(followUpTurn(), true);
  expect(await view.findByText("1 issue")).toBeTruthy();
});

test("a later turn's work makes good nothing in an earlier one", async () => {
  const view = draw([
    ...followUpTurn({ gotPast: false }),
    ...followUpTurn({ id: "u2" }),
  ]);
  expect(await view.findByText(EMAIL_DONE)).toBeTruthy();
  // The first turn stopped at its miss; the second got past its own.
  expect(view.getAllByText(ISSUES).map((issue) => issue.textContent)).toEqual([
    "1 issue",
  ]);
});
