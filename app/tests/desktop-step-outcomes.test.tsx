import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import { stepDetails } from "../src/components/channels/tool-activity";
import { forgetOpenedLines } from "../src/components/channels/tool-line";
import { settleReactWork } from "./settle-react-work";

/**
 * A STEP ON A PERSON'S WINDOWS COMPUTER SAYS WHAT HAPPENED, NOT WHAT IT WAS ASKED FOR.
 *
 * Found in the live check of 14 Dec 2026: a Bot asked to open Notepad, with no Windows computer yet,
 * was answered `{"ok":false,"notPerformed":true,…}`, and its step read "Opened program". Nothing was
 * opened. The desktop tools answer a step they didn't do in three ways (server desktop/tools.ts): that
 * shape, a refusal thrown as an error (the runtime puts `Error: ` in front), and an outcome nobody
 * knows (`outcome: "unknown"`). Each is held here on its own line and as a row of a folded run.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  forgetOpenedLines();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

const LAUNCH = "desktop_launch_app";
const ARGS = { path: "notepad.exe" };

const DONE = JSON.stringify({ ok: true, outcome: "confirmed" });
const NO_COMPUTER = JSON.stringify({
  ok: false,
  notPerformed: true,
  reason:
    "The person has no Windows computer yet, so nothing was done. Offer to create one.",
});
const STARTING = JSON.stringify({
  ok: false,
  starting: true,
  notPerformed: true,
  reason:
    "Your Windows computer is starting. Nothing was done; try this step again in a minute.",
});
const REFUSED_BY_GUEST =
  "Error: That program isn't on this organization's list (app_not_allowed) Tell the person.";
const UNKNOWN = JSON.stringify({
  ok: false,
  outcome: "unknown",
  maybeDelivered: true,
  reason: "The link closed before the computer answered.",
});

function lineText(result: string): string {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerToolLine
        args={JSON.stringify(ARGS)}
        name={LAUNCH}
        result={result}
      />
    </QueryClientProvider>,
  );
  const text = view.container.textContent ?? "";
  view.unmount();
  return text;
}

function row(result: string) {
  const item: ToolItem = {
    kind: "tool",
    id: "launch",
    toolCall: {
      id: "launch",
      type: "function",
      function: { name: LAUNCH, arguments: JSON.stringify(ARGS) },
    },
    result,
  };
  return stepDetails(item);
}

test("a step that happened says so", () => {
  expect(lineText(DONE)).toContain("Opened program");
  const done = row(DONE);
  expect(done.label).toBe("Opened program");
  expect(done.failed).toBe(false);
});

test.each([
  ["not performed", NO_COMPUTER],
  ["refused by the computer", REFUSED_BY_GUEST],
])("a step %s didn't open anything", (_case, result) => {
  const text = lineText(result);
  expect(text).toContain("Didn't open program");
  expect(text).not.toContain("Opened program");
  const step = row(result);
  // Beside "Didn't work", what was tried.
  expect(step.label).toBe("Open program");
  expect(step.failed).toBe(true);
});

test("a step waiting for the computer to start is not done yet", () => {
  const text = lineText(STARTING);
  expect(text).toContain("Open program, not done yet");
  expect(text).not.toContain("Opened program");
  const step = row(STARTING);
  expect(step.label).toBe("Open program, not done yet");
  expect(step.detail).toBe("The computer is still starting.");
  expect(step.failed).toBe(false);
});

test("a step whose outcome nobody knows is named as it was under way", () => {
  const text = lineText(UNKNOWN);
  expect(text).toContain("Opening program, interrupted");
  expect(text).not.toContain("Opened program");
  const step = row(UNKNOWN);
  expect(step.interrupted).toBe(true);
  expect(step.label).toBe("Opening program");
  expect(step.failed).toBe(false);
});
