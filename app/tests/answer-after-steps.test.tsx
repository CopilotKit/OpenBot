import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { queryClient } from "@/query-client";
import {
  ANSWER_LEAD,
  ASK,
  LAST_WORDS,
  ON_THE_WAY,
  TURN,
} from "./answer-after-steps.replay";
import { approvalInboxResponse } from "./approvals-api";
import { openWorkedFor } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's answer stays in view when its turn goes on to take more steps after it.
 *
 * Found in dogfooding: a Bot wrote "Total: 22.85 (12.50 + 7.25 + 3.10)", then ran two more
 * commands, said "I'll look for the script and run it with your amounts." and read a skill again,
 * and its turn ended there, on a step. The conversation took those last words for the answer and
 * folded everything else into "Worked through 9 steps", the total with it, so the person saw only
 * a line saying the Bot would go and look. A turn that ends on words was drawn as it should be.
 *
 * Claude Code collapses tool calls "with full text responses", and treats text hidden by a trailing
 * tool call as a bug; ChatGPT and Cursor fold completed tool activity into "Worked for".
 * So in a finished turn that ends on a step, only steps fold: every word the Bot said stays in
 * view, in order, and each run of steps between them is a line of its own.
 *
 * Drawn by the real transcript, through the renderers the app registers, from the turn as it was
 * stored (`answer-after-steps.replay.ts`).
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

test("a turn that ends on steps after its answer keeps the answer, and every word it said, in view", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ComputerTools />
        <CodingTools />
        <ChatTranscript busy={false} messages={TURN} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  await view.findByText(ASK);

  // The answer, without opening anything.
  const answer = await view.findByText(ANSWER_LEAD, { exact: false });
  expect(folded(answer)).toBe(false);
  expect(answer.closest('[data-slot="worked-for"]')).toBeNull();
  // And the rest of what the Bot said, in the order it said it.
  const words = [ON_THE_WAY, ANSWER_LEAD, LAST_WORDS].map((text) =>
    view.getByText(text, { exact: false }),
  );
  for (const said of words) {
    expect(folded(said)).toBe(false);
    expect(said.closest('[data-slot="worked-for"]')).toBeNull();
  }
  const [onTheWay, answered, lastWords] = words as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  expect(before(onTheWay, answered)).toBe(true);
  expect(before(answered, lastWords)).toBe(true);

  // Only the steps fold: each run of them between the Bot's words is one closed line, where it ran.
  const lines = [
    ...view.container.querySelectorAll<HTMLDetailsElement>(
      '[data-slot="worked-for"] > details, [data-slot="worked-for"] > div > details',
    ),
  ];
  expect(lines.length).toBe(4);
  for (const line of lines) expect(line.open).toBe(false);
  const [first, run, after, last] = lines as [
    HTMLDetailsElement,
    HTMLDetailsElement,
    HTMLDetailsElement,
    HTMLDetailsElement,
  ];
  expect(before(first, onTheWay)).toBe(true);
  expect(before(onTheWay, run) && before(run, answered)).toBe(true);
  expect(before(answered, after) && before(after, lastWords)).toBe(true);
  expect(before(lastWords, last)).toBe(true);

  // The reply's actions (Copy) once, at the end of the whole turn: under its last line of steps.
  const actions = [...view.container.querySelectorAll("[data-reply-actions]")];
  expect(actions).toHaveLength(1);
  const [copy] = actions as [HTMLElement];
  expect(before(last, copy)).toBe(true);
  expect(copy.closest("details")).toBeNull();
  expect(
    copy.querySelector('[data-testid="copilot-copy-button"]'),
  ).not.toBeNull();

  // Opened, the lines hold the steps, and none of the Bot's words.
  openWorkedFor(view.container);
  const opened = [
    ...view.container.querySelectorAll('[data-slot="worked-for"]'),
  ].map((line) => line.textContent ?? "");
  expect(opened.join("\n")).toContain("Read a skill");
  for (const line of opened) {
    expect(line).not.toContain(ANSWER_LEAD);
    expect(line).not.toContain(ON_THE_WAY);
    expect(line).not.toContain(LAST_WORDS);
  }
});
