import { expect, test } from "bun:test";
import { approvalPhrase, readToolName } from "../tool-name";

/**
 * The Routines tools that do what a Routines screen does (Run now, Delete goal, a check-in's page),
 * in the words a person reads: their step in a conversation, and what their approval card asks.
 */

test("each step says what it did, never the tool's own name", () => {
  const said = (tool: string, running = false) =>
    readToolName(`mcp__routines__${tool}`, running).label;
  expect(said("run_routine")).toBe("Started a routine");
  expect(said("run_routine", true)).toBe("Starting a routine");
  expect(said("delete_goal")).toBe("Deleted a goal");
  expect(said("list_check_ins")).toBe("Checked check-ins");
  expect(said("update_check_in")).toBe("Changed a check-in");
  expect(said("delete_check_in", true)).toBe("Removing a check-in");
  expect(said("run_check_in")).toBe("Started a look");
  expect(said("update_trigger")).toBe("Changed a trigger");
  expect(said("run_trigger_sample", true)).toBe("Running a trigger's sample");
  expect(said("list_github_event_sources")).toBe("Checked GitHub repositories");
  expect(said("disconnect_github_events", true)).toBe(
    "Disconnecting a repository",
  );
});

test("an approval asks by what it acts on, as the preview names it", () => {
  const asks = (tool: string, name?: string) =>
    approvalPhrase({
      toolRef: `routines/${tool}`,
      scope: "routines",
      ...(name === undefined
        ? {}
        : { target: { change: { subject: { name } } } }),
    });
  expect(asks("delete_goal", "Ship 1.3")).toBe("delete the goal “Ship 1.3”");
  expect(asks("delete_check_in", "Vendor renewal")).toBe(
    "remove the check-in “Vendor renewal”",
  );
  expect(asks("update_check_in", "Vendor renewal")).toBe(
    "change the check-in “Vendor renewal”",
  );
  expect(asks("run_routine", "Morning brief")).toBe("run “Morning brief” now");
  expect(asks("run_check_in", "Chief of Staff")).toBe(
    "have “Chief of Staff” look now",
  );
  expect(asks("update_trigger", "Triage new issues")).toBe(
    "change a trigger on the goal “Triage new issues”",
  );
  expect(asks("run_trigger_sample", "Triage new issues")).toBe(
    "start the goal “Triage new issues” with a sample event",
  );
  expect(asks("disconnect_github_events", "acme/storefront")).toBe(
    "stop “acme/storefront” sending events to your goals",
  );
  // Without a name, still in plain words, never "Delete goal on Routines".
  expect(asks("delete_goal")).toBe("delete a goal");
  expect(asks("disconnect_github_events")).toBe(
    "stop a repository sending events to your goals",
  );
});
