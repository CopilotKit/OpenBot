import { describe, expect, test } from "bun:test";
import {
  type AuditEvent,
  decisionDetails,
  decisionText,
  subjectText,
} from "../src/components/audit/audit-cells";
import { outcomeOf } from "../src/lib/audit/outcome";

/*
 * Three rows as the G1 end-to-end run found them on Activity, each with words a person should never
 * read: a planted remember drawn as "Allowed", "Tell a task more" naming its task by a raw id, and an
 * action that was not carried out saying "Not done" twice with a stored action name. The payloads are
 * the server's, as that run wrote them.
 */

const TASK_ID = "6f1c2a9e-3b4d-4e5f-8a6b-7c8d9e0f1a2b";

function row(
  eventType: string,
  payload: Record<string, unknown>,
  extra: Partial<AuditEvent> = {},
): AuditEvent {
  return {
    id: `row-${eventType}`,
    actorUserId: "person-1",
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType: "memory",
    targetId: "memory-1",
    payload,
    createdAt: "2026-12-03T10:00:00.000Z",
    ...extra,
  } as AuditEvent;
}

describe("Skip approvals", () => {
  test("a step it let through says so, beside the row for who turned it on", () => {
    // As the server writes them.
    const ran = row(
      "approval.evaluated",
      {
        outcome: {
          behaviour: "allow",
          source: "skip_approvals",
          skippedBy: "conversation",
          kind: "sending",
        },
      },
      { targetType: "tool" },
    );
    expect(decisionText(ran)).toBe("Allowed: approvals were skipped");
    expect(outcomeOf(ran)).toBe("allowed");
    const changed = (skipApprovals: boolean | null, layer: string) =>
      decisionText(
        row(
          "approval.settings_changed",
          { changed: { skipApprovals }, before: {}, layer },
          { targetType: "approval_settings" },
        ),
      );
    expect(changed(true, "conversation")).toBe(
      "Turned on Skip approvals for one conversation",
    );
    expect(changed(false, "bot")).toBe(
      "Turned off Skip approvals for this Bot",
    );
    expect(changed(null, "conversation")).toBe(
      "Follows the Bot's Skip approvals again",
    );
    // Any other settings change reads as it did.
    expect(
      decisionText(
        row(
          "approval.settings_changed",
          { changed: { autoReview: true } },
          { targetType: "approval_settings" },
        ),
      ),
    ).not.toMatch(/Skip/);
  });
});

describe("a memory waiting for the person", () => {
  test("a Bot's remember the person hasn't confirmed reads as waiting, never Allowed", () => {
    const held = row("memory.remembered", {
      formedBy: "bot",
      formedByBot: "bot-1",
      reviewState: "unreviewed",
      outcome: "waiting_for_review",
    });
    expect(decisionText(held)).toBe("Waiting for a person");
    expect(decisionText(held, false)).toBe("Waiting for a person");
    // Not refused and not failed: it is in the same family as an approval waiting on the person.
    expect(outcomeOf(held)).toBe("allowed");
    expect(
      decisionText(
        row("approval.requested", { reason: "x" }, { targetType: "approval" }),
      ),
    ).toBe("Waiting for a person");
  });

  test("an app's read that brought memories in waits for the person too; one that only took some out does not", () => {
    const read = (written: number) =>
      row(
        "memory.imported",
        {
          outcome: "imported",
          read: 3,
          written,
          discarded: 1,
          reviewState: "unreviewed",
        },
        { targetType: "memory_source", initiatorKind: "memory" },
      );
    expect(decisionText(read(2))).toBe("Waiting for a person");
    expect(decisionText(read(0))).not.toBe("Waiting for a person");
  });

  test("a remember the person asked for, kept at once, still reads as done", () => {
    expect(
      decisionText(
        row("memory.remembered", {
          reviewState: "confirmed",
          outcome: "saved",
        }),
      ),
    ).toBe("Allowed");
  });
});

describe("a task, by its name", () => {
  test("a refused follow_up that named its task by id never shows the id", () => {
    const refused = row(
      "task.follow_up_refused",
      { bot: "bot-1", reason: "missing_message", asked: TASK_ID },
      { targetType: "agent", targetId: "bot-1" },
    );
    expect(subjectText(refused)).toBe("");
    expect(subjectText(refused, false)).toBe("");
  });

  test("a task the row names reads by its title, and what the Bot called a task nobody found reads as it said it", () => {
    expect(
      subjectText(
        row(
          "task.followed_up",
          { task: TASK_ID, title: "Plan next week", message: "Add Friday." },
          { targetType: "task", targetId: TASK_ID },
        ),
      ),
    ).toBe("Plan next week");
    expect(
      subjectText(
        row(
          "task.stop_refused",
          { reason: "no_match", asked: "the moon landing" },
          { targetType: "agent", targetId: "bot-1" },
        ),
      ),
    ).toBe("the moon landing");
  });
});

describe("an allowed action that was not carried out", () => {
  const notDone = (outcome: string, reason: string) =>
    row(
      "approval.not_carried_out",
      {
        outcome,
        reason,
        decision: "allow_once",
        bot: "bot-1",
        tool: "field-notes/save_field_note",
      },
      { targetType: "approval", targetId: "approval-1" },
    );

  test("says Not done once, in plain words, and never the stored action name", () => {
    const event = notDone(
      "recheck_refused",
      "Not done: This Bot has not been given the tool field-notes/save_field_note. Ask the person again if it is still needed.",
    );
    expect(decisionText(event)).toBe("Not done");
    const lines = decisionDetails(event);
    expect(lines).toEqual([
      "The Bot no longer had this action when it came to run.",
    ]);
    for (const line of lines) {
      expect(line).not.toMatch(/Not done/i);
      expect(line).not.toContain("field-notes/save_field_note");
      expect(line).not.toMatch(/the person/i);
    }
    // A server since Dec 2026 names the tool in words: read the same way.
    expect(
      decisionDetails(
        notDone(
          "recheck_refused",
          "Not done: This Bot has not been given “Save field note” on Field Notes. Ask the person again if it is still needed.",
        ),
      ),
    ).toEqual(["The Bot no longer had this action when it came to run."]);
  });

  test("every way it can end reads once, without the Bot's next step", () => {
    const cases: [string, string][] = [
      ["recheck_refused", "Not done."],
      [
        "recheck_refused",
        "Not done: The rule that allowed this was removed before it ran. Ask the person again if it is still needed.",
      ],
      [
        "abandoned",
        "Not done: this action could not be carried out (worker gave up after 5 tries on notes/create_note). Check whether it happened before asking the person again.",
      ],
      [
        "left",
        "Not done: this action could not be carried out (the conversation was left). Check whether it happened before asking the person again.",
      ],
      [
        "outcome_unknown",
        "This action was started but its outcome is unknown. It was not repeated. Check whether it happened before asking the person again.",
      ],
    ];
    for (const [outcome, reason] of cases) {
      const lines = decisionDetails(notDone(outcome, reason));
      expect([outcome, lines.length]).toEqual([outcome, 1]);
      const [line = ""] = lines;
      expect(line).not.toMatch(/^Not done/i);
      expect(line).not.toMatch(/\b[\w.-]+\/[\w.-]+\b/);
      expect(line).not.toMatch(/the person|before asking/i);
    }
  });
});
