import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { openEveryFold } from "./open-folds";
import {
  ANSWER,
  CARD_TITLE,
  FAILURES,
  type Failure,
  retriedTurn,
} from "./retried-card.data";
import { settleReactWork } from "./settle-react-work";

/**
 * A CARD WHOSE CALL FAILED AND THAT THE BOT THEN MADE AGAIN, AND GOT THROUGH, GIVES WAY TO THE LINE OF
 * WORK.
 *
 * FOUND IN THE HARNESS ROUND'S LIVE PROOFS (15 Dec 2026): a Bot called an OpenBot settings tool with
 * an argument it got wrong, called it again correctly, and the chat kept the first call's card, in
 * its failed state, above the card that worked. Every leader keeps a retried call inside the line of
 * work (ChatGPT's and Cursor's "Worked for", Claude's summary of what it ran, Claude Code's one-line
 * error under the call), so here the failed attempt is a step of the turn's work: still listed, opened,
 * and never a card of its own in view.
 *
 * Drawn the two ways the chat draws a turn: as the agent hands the transcript a live run's messages,
 * and as a reload reads the stored thread (`readableTurns`). Each with the failure the three ways it
 * reaches the chat: the server's answer (the built-in Bot and any Bot over AG-UI alike, since the
 * server answers the call), the Claude Agent SDK harness's wrapper, and Claude Code's own error.
 * The server is faked at the HTTP boundary only.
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

type Path = "live" | "reload";

/*
 * Drawn inside an awaited async act: the transcript draws each card once the settings cards have
 * loaded (lazy-cards.tsx), and a plain render's act would drop that render (./dropped-suspense.ts).
 */
async function draw(stored: unknown[], path: Path, busy = false) {
  let messages = stored as Message[];
  if (path === "reload") {
    const read = readableTurns(stored);
    expect(read.unreadable).toBe(0);
    messages = read.messages;
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <CopilotKitProvider>
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return act(async () =>
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
}

/** The settings cards drawn in view, by their state (`SettingsReadCard`'s `data-state`). */
function cardStates(root: ParentNode): (string | null)[] {
  return [...root.querySelectorAll("[data-settings-card]")].map((card) =>
    card.getAttribute("data-state"),
  );
}

const FAILURE_KINDS = Object.keys(FAILURES) as Failure[];

for (const path of ["live", "reload"] as const)
  for (const failure of FAILURE_KINDS) {
    test(`(${path}, ${failure}) a call the Bot got wrong and then made again: one card, the one that worked, and the miss is a step of the work`, async () => {
      const view = await draw(retriedTurn({ failure }), path);
      expect(await view.findByText(ANSWER)).toBeTruthy();
      // The cards load a moment after the conversation (settings-tools/lazy-cards.tsx).
      expect(await view.findByText(CARD_TITLE)).toBeTruthy();
      // Only the card that worked is in view: no failed card, and nothing said as an alert.
      expect(cardStates(view.container)).toEqual(["done"]);
      expect(view.queryAllByRole("alert")).toHaveLength(0);
      // Opened, the turn's work lists the miss as a step, and draws no second card for it.
      openEveryFold(view.container);
      const steps = await view.findAllByRole("list", { name: "Tool steps" });
      // One row: the miss. (Opened, a row draws what came back inside it, its own list included.)
      expect(
        steps.flatMap((list) => [...list.querySelectorAll(":scope > li")]),
      ).toHaveLength(1);
      expect(cardStates(view.container)).toEqual(["done"]);
    });

    test(`(${path}, ${failure}) while the turn still runs, the retry that worked makes the miss a step at once`, async () => {
      const view = await draw(
        retriedTurn({ failure, upTo: "retried" }),
        path,
        true,
      );
      expect(await view.findByText(CARD_TITLE)).toBeTruthy();
      expect(cardStates(view.container)).toEqual(["done"]);
      expect(view.queryAllByRole("alert")).toHaveLength(0);
    });
  }

test("a miss the Bot has not retried yet, while its turn runs, is still its failed card", async () => {
  const view = await draw(retriedTurn({ upTo: "failed" }), "live", true);
  await view.findByRole("alert");
  expect(cardStates(view.container)).toEqual(["failed"]);
});

test("a miss the Bot stopped at stays in view as its failed card, after the turn and after a reload", async () => {
  for (const path of ["live", "reload"] as const) {
    const view = await draw(retriedTurn({ retried: false }), path);
    await view.findByRole("alert");
    expect(cardStates(view.container)).toEqual(["failed"]);
    cleanup();
    forgetOpenedLines();
  }
});
