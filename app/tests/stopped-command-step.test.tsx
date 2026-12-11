import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import {
  ToolActivity,
  type ToolGroup,
} from "../src/components/channels/tool-activity";
import { TurnInFlightContext } from "../src/components/gallery/streaming";

/*
 * A command the person stopped, as one row of a folded run of the Bot's steps. Found on 2026-11-30:
 * Stop pressed while a Bot ran a command, and the command still read "Running a command" once the
 * Bot had stopped. A row says "Not completed" for a step its stopped turn left with no answer, and a
 * command's row named it "Running a command" beside that. Opened again, the runtime's own answer for
 * the stopped step (`{ status: "stopped", ... }`) read as a command that didn't work.
 * stopped-command-layout.test.tsx drives the same Stop in a real browser, on the command's own line.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

const BUILD = "pdflatex -interaction=nonstopmode report.tex";
/** What the runtime answers a step its run was stopped under with, as the thread keeps it. */
const RUNTIME_STOPPED = JSON.stringify({
  status: "stopped",
  reason: "stop_requested",
  message: "Run stopped by user",
});

function command(id: string, line: string, result?: string): ToolItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: {
        name: "computer_run_command",
        arguments: JSON.stringify({ command: line }),
      },
    },
    ...(result === undefined ? {} : { result }),
  };
}

/**
 * Two commands: one that ran, and the build, answered or not. The turn going, they are the newest
 * row. Opened, as the person opens it.
 */
function steps(build: string | undefined, turn: "going" | "over") {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <TurnInFlightContext.Provider value={turn === "going"}>
        <ToolActivity
          active={turn === "going"}
          group={
            {
              kind: "tools",
              id: "g",
              steps: [
                command(
                  "ls",
                  "ls",
                  JSON.stringify({
                    ok: true,
                    exitCode: 0,
                    stdout: "report.tex",
                  }),
                ),
                command("build", BUILD, build),
              ],
            } satisfies ToolGroup
          }
        />
      </TurnInFlightContext.Provider>
    </QueryClientProvider>,
  );
  for (const summary of view.container.querySelectorAll("summary"))
    fireEvent.click(summary);
  return view.container.textContent ?? "";
}

test("a command its stopped turn left with no answer reads as not completed, never as running", () => {
  const text = steps(undefined, "over");
  expect(text).toContain("Run a command");
  expect(text).toContain("Not completed");
  expect(text).not.toContain("Running");
});

test("the runtime's answer for a command its run was stopped under reads the same, not as a failure", () => {
  const text = steps(RUNTIME_STOPPED, "over");
  expect(text).toContain("Run a command");
  expect(text).toContain("Not completed");
  expect(text).not.toContain("Didn't work");
  expect(text).not.toContain("Run stopped by user");
  expect(text).not.toContain("Running");
});

test("while its turn is still going, a command with no answer is running", () => {
  const text = steps(undefined, "going");
  expect(text).toContain("Running a command");
  expect(text).toContain("In progress");
  expect(text).not.toContain("Not completed");
});
