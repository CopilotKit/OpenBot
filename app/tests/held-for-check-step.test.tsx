import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import {
  ToolActivity,
  type ToolGroup,
} from "../src/components/channels/tool-activity";
import { forgetOpenedLines } from "../src/components/channels/tool-line";

/*
 * A step that sends or saves something for people is held once when it cites something nothing in
 * the conversation gave the Bot (a person on no call, a time past a call's end, a link a lookup found
 * missing). Nothing went out, nothing went wrong, and the Bot carried on. A person reading the thread
 * sees the step held for a check, in plain words: never an error, never "Blocked", and never what the
 * Bot was told.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  forgetOpenedLines();
});
afterAll(() => GlobalRegistrator.unregister());

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** What the server answers a held step with, as the thread holds it (plugins/grounding.ts). */
const HELD = [
  "Held for a check, nothing was sent or saved: what this step sends or saves for people must come from this conversation, and these came from no tool result, read-back, helper's answer or message here:",
  "- Jun Sik Ha: a person named as speaking whom no transcript, result or message in this conversation names.",
  "Read each one back from its source, or take it out, then make this call again.",
  '[OpenBot grounding check, held:["speaker:jun sik ha"]]',
].join("\n");
const SAID =
  "This step was held to check what it cites against what the Bot read.";
const DRAFT = "mcp__composio-gmail__GMAIL_CREATE_EMAIL_DRAFT";

function open(container: HTMLElement) {
  for (
    let summary = container.querySelector("details:not([open]) > summary");
    summary;
    summary = container.querySelector("details:not([open]) > summary")
  )
    fireEvent.click(summary);
}

function expectHeld(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).toContain(SAID);
  expect(text).toContain(
    "Nothing was sent or saved, and the Bot carried on from here.",
  );
  // What the Bot was told is for the Bot.
  expect(text).not.toContain("Jun Sik Ha");
  expect(text).not.toContain("grounding check, held");
  // Not an error, not a refusal, not still running.
  expect(text).not.toContain("didn't work");
  expect(text).not.toContain("Blocked");
  expect(container.querySelector(".text-destructive")).toBeNull();
  expect(container.querySelector(".tool-line-running")).toBeNull();
}

test("a held step on its own line reads as held for a check, in plain words", () => {
  for (const result of [HELD, JSON.stringify(HELD)]) {
    const view = render(<ServerToolLine name={DRAFT} result={result} />);
    open(view.container);
    expectHeld(view.container);
    cleanup();
  }
});

test("a held step in a group of steps reads the same, and the step after it reads as done", () => {
  const step = (id: string, result: string): ToolItem => ({
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: { name: DRAFT, arguments: JSON.stringify({ body: "Hi" }) },
    },
    result,
  });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity
        active={false}
        group={
          {
            kind: "tools",
            id: "g",
            steps: [step("held", HELD), step("sent", '{"ok":true,"id":"r1"}')],
          } satisfies ToolGroup
        }
      />
    </QueryClientProvider>,
  );
  open(view.container);
  expectHeld(view.container);
});
