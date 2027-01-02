/**
 * The phone's step line for an app's action says the action's own title, as its approval card does, from the same
 * table the web app learns (getShortenedToolNames' `titles`), for any Bot's call.
 *
 * FOUND AFTER THE WEB FIX (1 Jan 2027): a titled action read "Open new issue" on its card and "Create issue" on its
 * step, on the phone too, which never learned the server's names table.
 */
import { expect, test } from "bun:test";
import { approvalTitle } from "../../shared/tool-name";
import { stepLine } from "../src/run-steps";
import { learnToolNames } from "../src/tool-names-learn";

/** What the server answers, as api/openapi.yaml's ShortenedToolNames says it. */
const SERVER_ANSWER = {
  names: {},
  titles: { "mcp__acme-tracker__create_issue": "Open new issue" },
};

test("a titled action's step on the phone says its title, as its card does", () => {
  const call = { name: "mcp__acme-tracker__create_issue", args: "{}" };
  // Before the table is learned, the phone reads the tool's name in words.
  expect(stepLine(call).label).toBe("Create issue");
  expect(learnToolNames(SERVER_ANSWER)).toBe(1);
  const line = stepLine(call);
  expect(line.label).toBe("Open new issue");
  // The phone's line, on the app by its added name, is the card's heading.
  expect(
    approvalTitle({
      toolRef: "acme-tracker/create_issue",
      scope: "acme-tracker",
      appTitle: "Acme Tracker",
      toolTitle: "Open new issue",
    }),
  ).toBe(`${line.label} on Acme Tracker`);
  // Its untitled neighbour still reads its name in words.
  expect(
    stepLine({ name: "mcp__acme-tracker__close_issue", args: "{}" }).label,
  ).toBe("Close issue");
});

test("a server from before titles, or one that answers nothing, changes no step", () => {
  expect(learnToolNames({})).toBe(0);
  expect(learnToolNames({ names: {} })).toBe(0);
  expect(
    stepLine({ name: "mcp__acme-tracker__reopen_issue", args: "{}" }).label,
  ).toBe("Reopen issue");
});
