import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { queryClient } from "@/query-client";
import {
  ANSWER_LEAD,
  CORRECTION,
  CORRECTION_LINK,
  TASK_TURN,
  TURN,
} from "./answer-before-a-later-step.replay";
import { approvalInboxResponse } from "./approvals-api";
import { openWorkedFor } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * What a Bot writes to the person is never folded away: only its steps fold.
 *
 * Found in the parity runs (EA PX-01, 12 Dec 2026): a Bot wrote its whole answer, read one source
 * again, and ended with a one-paragraph correction. The conversation took the correction for the
 * answer and folded the answer itself into "Worked through 12 steps", so the person saw only the
 * correction unless they opened the steps.
 *
 * The leaders keep a reply's words in view and fold only the tool activity: Claude Code shows the
 * text between tool calls in the conversation, and its users file text folded under a tool group as
 * a bug; Cursor folds completed tool activity into "Worked for"; Codex users ask for commentary to
 * stay visible after the final answer (read 12 Dec 2026).
 *
 * Drawn by the real transcript, through the renderers the app registers, from the turn as it was
 * stored (`answer-before-a-later-step.replay.ts`).
 */

const originalFetch = globalThis.fetch;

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
      const approvals = approvalInboxResponse(url.pathname, { requests: [] });
      if (approvals) return approvals;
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

/** Whether an element is behind a closed fold: what a person sees without opening anything. */
function folded(element: Element): boolean {
  for (
    let fold = element.closest("details");
    fold;
    fold = fold.parentElement?.closest("details") ?? null
  )
    if (!fold.open) return true;
  return false;
}

/** Whether `a` is drawn above `b` in the conversation. */
function before(a: Node, b: Node): boolean {
  return Boolean(
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

for (const [where, turn] of [
  ["a conversation", TURN],
  ["a task's thread", TASK_TURN],
] as const)
  for (const busy of [false, true])
    test(`an answer written before a later step stays in view, above what follows it, in ${where} (${busy ? "while the turn runs" : "once it is over"})`, async () => {
      const drawn = (messages: typeof TURN, running: boolean) => (
        <QueryClientProvider client={queryClient}>
          <CopilotKitProvider>
            <ComputerTools />
            <CodingTools />
            <ChatTranscript
              busy={running}
              messages={messages}
              restoring={false}
            />
          </CopilotKitProvider>
        </QueryClientProvider>
      );
      // The person asks (or the task is briefed), and the Bot's turn arrives live, as in the parity runs.
      const view = render(drawn(turn.slice(0, 1), true));
      await waitFor(() =>
        expect(
          view.container.querySelector('[data-message-id="ask"]'),
        ).not.toBeNull(),
      );
      view.rerender(drawn(turn, busy));

      // The answer and the correction, both in view without opening anything, in the order written.
      const answer = await view.findByText(ANSWER_LEAD, { exact: false });
      // Revealed at a reader's pace, as a reply that arrives live is.
      await view.findByRole(
        "link",
        { name: CORRECTION_LINK },
        { timeout: 10_000 },
      );
      const correction = view.getByText(CORRECTION, { exact: false });
      for (const said of [answer, correction]) {
        expect(folded(said)).toBe(false);
        expect(said.closest('[data-slot="worked-for"]')).toBeNull();
      }
      expect(before(answer, correction)).toBe(true);

      // Only the steps fold: the searches above the answer, the read between it and the correction.
      const lines = [
        ...view.container.querySelectorAll<HTMLElement>(
          '[data-slot="worked-for"]',
        ),
      ];
      expect(lines.length).toBe(2);
      const [searches, read] = lines as [HTMLElement, HTMLElement];
      expect(before(searches, answer)).toBe(true);
      expect(before(answer, read) && before(read, correction)).toBe(true);

      // The correction's link is the page it named, and the words end where the Bot ended them: no
      // "__" added for the one inside the link's address (EB PX-01).
      await waitFor(
        () =>
          expect(
            view
              .getByRole("link", { name: CORRECTION_LINK })
              .getAttribute("href"),
          ).toContain("?__blob=publicationFile"),
        { timeout: 10_000 },
      );
      if (!busy) {
        const paragraph = correction.closest("p") ?? correction;
        await waitFor(
          () =>
            expect(paragraph.textContent?.trim()).toEndWith(
              `${CORRECTION_LINK}.`,
            ),
          { timeout: 10_000 },
        );
        expect(paragraph.textContent).not.toContain("__");
      }

      // Opened, the lines hold the steps and none of the Bot's words.
      openWorkedFor(view.container);
      for (const line of lines) {
        expect(line.textContent ?? "").not.toContain(ANSWER_LEAD);
        expect(line.textContent ?? "").not.toContain(CORRECTION);
      }
    }, 30_000);
