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
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { SendFileTool } from "@/lib/copilot/send-file-tool";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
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
}, BROWSER_TEARDOWN_MS);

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

test("two sends that sent nothing fold into the Bot's one line of work as issues, and only the file that arrived is in view, now and on reload", async () => {
  // A reload draws from the stored thread, which is this same list: drawn twice, from scratch.
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(KITE_TURN);
    // The file that arrived is the card, as before.
    expect(
      await view.findByRole("figure", {
        name: "File from the Bot: purple_kite.png",
      }),
    ).toBeTruthy();
    // No miss stands on its own between the commands and the file.
    expect(view.queryByText("Didn't send a file")).toBeNull();
    expect(view.queryByText("Blocked: Send a file")).toBeNull();
    expect(view.queryByText(MISSING)).toBeNull();
    expect(view.queryByText(OUTSIDE)).toBeNull();
    // One line holds all of the work. The Bot got past every miss (it wrote the file and sent it),
    // so none of them is counted against it (`recoveredSteps`), nor counted as done: the command
    // that didn't work is not one of the commands it ran (`countedSteps`).
    const line = view.getByText(
      "Read 1 file, ran 2 commands and tried to send 2 files",
    );
    expect(view.queryByText(/^\d+ issues?$/)).toBeNull();
    expect(view.queryAllByText(/^Ran (a|\d) command/)).toHaveLength(0);
    // Between the Bot's first words and the file, that line and nothing else.
    expect(view.container.textContent).toContain(
      "I'll draw this myself as an illustration.Read 1 file, ran 2 commands and tried to send 2 filespurple_kite.png",
    );

    // Opened, each miss is a row saying what was tried and why nothing arrived.
    fireEvent.click(line);
    const steps = within(await view.findByRole("list", { name: "Tool steps" }));
    expect(steps.getByText(MISSING)).toBeTruthy();
    expect(steps.getByText(OUTSIDE)).toBeTruthy();
    expect(steps.getAllByText("Send a file")).toHaveLength(2);
    // The command that failed, and the send aimed at a file not yet written; the absolute path was
    // turned away.
    expect(steps.getAllByText("Didn't work")).toHaveLength(2);
    expect(steps.getAllByText("Blocked")).toHaveLength(1);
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

test("a send that sent nothing on its own, made good by the file a moment later, is a folded line of work and not a failure, now and on reload", async () => {
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(deckTurn());
    expect(
      await view.findByRole("figure", {
        name: `File from the Bot: ${DECK_FILE.name}`,
      }),
    ).toBeTruthy();
    // Nothing above the deck says it went wrong.
    expect(view.queryByText("Didn't send a file")).toBeNull();
    expect(view.queryByText(DECK_MISSING)).toBeNull();
    // The miss is one quiet folded line, after the Bot's words and before the deck.
    // The deck arrived, so the miss is not counted as an issue (`recoveredSteps`).
    const line = view.getByText("Tried to send a file");
    expect(view.queryByText(/^\d+ issues?$/)).toBeNull();
    expect(view.container.textContent).toContain(
      "as a Google Slides deck.Tried to send a fileBoard update U18.pptx",
    );
    // Opened, it says what was tried and why nothing arrived.
    fireEvent.click(line);
    const steps = within(await view.findByRole("list", { name: "Tool steps" }));
    expect(steps.getByText(DECK_MISSING)).toBeTruthy();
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
  // The same one line of work as a send from the computer; the file arrived, so no miss is counted.
  fireEvent.click(
    view.getByText("Read 1 file, ran 2 commands and tried to send 2 files"),
  );
  expect(view.queryByText(/^\d+ issues?$/)).toBeNull();
  const steps = within(await view.findByRole("list", { name: "Tool steps" }));
  expect(steps.getAllByText("Send a file")).toHaveLength(2);
  expect(
    steps.getByText(
      "purple_kite.png couldn't be read as base64. Nothing was sent.",
    ),
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain("iVBORw0KGgo");
  expect(view.container.textContent).not.toContain("not base64 at all");
});
