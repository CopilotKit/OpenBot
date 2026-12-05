import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  SEND_FILE_CONTENTS_TOOL,
  SEND_FILE_TOOL,
} from "@openbot/shared/send-file";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { SendFileTool } from "@/lib/copilot/send-file-tool";
import { readableTurns } from "@/lib/copilot/thread-messages";
import {
  DECK_FILE,
  DECK_MISSING,
  deckTurn,
  KITE_TURN,
  kiteTurn,
} from "./failed-send-folds.data";
import { settleReactWork } from "./settle-react-work";

/**
 * A file a Bot tried to send and that never arrived, as the conversation draws it, live and after a
 * reload.
 *
 * FOUND IN DOGFOODING. Asked for a picture, a Bot drew one with code on its computer, sent it before
 * the file was written ("There's no file at out/purple_kite.png in the workspace"), tried an absolute
 * path ("/app/out/purple_kite.png isn't a file in the workspace"), wrote the file and sent it. Each
 * miss was a line of its own, amber then red, between its commands and right above the file that
 * did arrive, and read as the request having failed. A send that delivered nothing now folds into the
 * line of work around it as one of its issues, as a failed command does; the file that arrived is
 * still the card in view, and a miss is still there when the line is opened.
 *
 * Read the way a reopened conversation is: turns in the history store's own dialect, through
 * `readableTurns`, into the app's transcript with the renderers the app registers. The server is
 * faked at the HTTP boundary only, answering an attachment's address as the real one does.
 */

const server = setupServer(
  http.head(
    "*/api/v2/organizations/:organizationId/attachments/:id",
    () => new HttpResponse(null, { status: 200 }),
  ),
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
});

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
        <SendFileTool />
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

const MISSING =
  "There's no file at out/purple_kite.png in the workspace. Nothing was sent.";
const OUTSIDE =
  "/app/out/purple_kite.png isn't a file in the workspace. Nothing was sent.";

/** The turn's line (`TurnLine`), once it is drawn. */
async function turnLineOf(view: ReturnType<typeof draw>) {
  return waitFor(() => {
    const line = view.container.querySelector<HTMLDetailsElement>(
      'details[data-slot="turn-line"]',
    );
    if (!line) throw new Error("Expected the turn's line");
    return line;
  });
}

test("two sends that sent nothing are rows of the Bot's one line of work, counted as issues, and only the file that arrived is in view, now and on reload", async () => {
  // A reload draws from the stored thread, which is this same list: drawn twice, from scratch.
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(KITE_TURN);
    // The file that arrived is the card, as before, outside the line.
    const card = await view.findByRole("figure", {
      name: "File from the Bot: purple_kite.png",
    });
    expect(card.closest("details")).toBeNull();
    // One line holds all of the work and counts the misses with the failed command; with issues
    // in it, it stays open, so what went wrong is in view.
    const line = await turnLineOf(view);
    expect(line.open).toBe(true);
    const summary = line.querySelector("summary")?.textContent ?? "";
    expect(summary).toContain("Worked through 6 steps");
    expect(summary).toContain("3 issues");
    // No miss stands on its own outside it: each is a row of the line saying what was tried and why
    // nothing arrived.
    expect(view.queryByText("Didn't send a file")).toBeNull();
    expect(view.queryByText("Blocked: Send a file")).toBeNull();
    const steps = within(
      within(line).getByRole("list", { name: "Tool steps" }),
    );
    expect(steps.getByText(MISSING)).toBeTruthy();
    expect(steps.getByText(OUTSIDE)).toBeTruthy();
    expect(steps.getAllByText("Send a file")).toHaveLength(2);
    // The command that failed, and the send aimed at a file not yet written; the absolute path was
    // turned away.
    expect(steps.getAllByText("Didn't work")).toHaveLength(2);
    expect(steps.getAllByText("Blocked")).toHaveLength(1);
    // In order: the line, what the Bot said first inside it, then the file under it.
    const read = view.container.textContent ?? "";
    expect(read.indexOf("Worked through 6 steps")).toBeLessThan(
      read.indexOf("I'll draw this myself as an illustration."),
    );
    expect(
      read.indexOf("I'll draw this myself as an illustration."),
    ).toBeLessThan(read.indexOf("purple_kite.png"));
    cleanup();
    forgetOpenedLines();
  }
});

test("a send that sent nothing, with no other work beside it, is still its own line", async () => {
  const view = draw(
    kiteTurn({ onlyTheMiss: true, tool: SEND_FILE_TOOL }) as unknown[],
  );
  expect(await view.findByText("Didn't send a file")).toBeTruthy();
  expect(view.getByText(MISSING)).toBeTruthy();
});

test("a send that sent nothing on its own, made good by the file a moment later, is a row of the turn's folded line and not a failure, now and on reload", async () => {
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(deckTurn());
    const deck = await view.findByRole("figure", {
      name: `File from the Bot: ${DECK_FILE.name}`,
    });
    // Nothing above the deck says it went wrong: the miss is a row of the turn's line, which folds as
    // a turn's does, counting it as one issue, and the deck is under it.
    expect(view.queryByText("Didn't send a file")).toBeNull();
    expect(view.queryByText(DECK_MISSING)).toBeNull();
    expect(deck.closest("details")).toBeNull();
    const line = await turnLineOf(view);
    expect(line.open).toBe(false);
    expect(line.querySelector("summary")?.textContent).toContain("1 issue");
    // Opened, it says what was tried and why nothing arrived.
    fireEvent.click(line.querySelector("summary") as HTMLElement);
    const lists = await within(line).findAllByRole("list", {
      name: "Tool steps",
    });
    expect(lists.some((list) => list.textContent?.includes(DECK_MISSING))).toBe(
      true,
    );
    cleanup();
    forgetOpenedLines();
  }
});

test("the same miss with no file after it is still said plainly", async () => {
  const view = draw(deckTurn({ mended: false }));
  expect(await view.findByText("Didn't send a file")).toBeTruthy();
  expect(view.getByText(DECK_MISSING)).toBeTruthy();
  expect(view.queryByText("Tried to send a file")).toBeNull();
});

test("a file sent with its contents that was refused is a row of the same work, and its contents are never shown", async () => {
  const view = draw(kiteTurn({ tool: SEND_FILE_CONTENTS_TOOL }) as unknown[]);
  expect(
    await view.findByRole("figure", {
      name: "File from the Bot: purple_kite.png",
    }),
  ).toBeTruthy();
  expect(view.queryByText("Blocked: Send a file")).toBeNull();
  // The same one line of work as a send from the computer, its misses counted with the command.
  const line = await turnLineOf(view);
  expect(line.querySelector("summary")?.textContent).toContain("3 issues");
  const steps = within(within(line).getByRole("list", { name: "Tool steps" }));
  expect(steps.getAllByText("Send a file")).toHaveLength(2);
  expect(
    steps.getByText(
      "purple_kite.png couldn't be read as base64. Nothing was sent.",
    ),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("iVBORw0KGgo");
  expect(view.container.textContent).not.toContain("not base64 at all");
});
