import { describe, expect, test } from "bun:test";
import { auditEventWords, auditTypeWords } from "@openbot/shared/audit-words";
import type { AuditOutcome } from "@openbot/shared/audit-outcome";
import {
  DID_NOT_HAPPEN_EVENT_TYPES,
  eventTypeFilter,
  outcomeOf,
  REFUSED_EVENT_TYPES,
} from "../src/lib/audit/outcome";

/**
 * What the audit page says about a row, which for a refusal has exactly one wrong answer.
 *
 * The page falls back to "Allowed" for anything it does not recognise, which is right for the many
 * rows that are neither a refusal nor a failure. For a refusal it is the opposite of what happened,
 * on the screen somebody opens to find out what happened.
 */

describe("what the trail says a row was", () => {
  test("names a hop a boundary refused as a refusal", () => {
    expect(outcomeOf("agent.handoff_refused")).toBe("refused");
  });

  test("names a sign-in turned away as a refusal", () => {
    expect(outcomeOf("session.refused")).toBe("refused");
  });

  test("names a rotation the vault refused as a refusal", () => {
    expect(outcomeOf("credential.rotation_refused")).toBe("refused");
  });

  test("names a computer of its own refused to a Bot as a refusal", () => {
    expect(outcomeOf("bot.isolation_refused")).toBe("refused");
  });

  test("names a Bot on its own server shared with everyone by a member as a refusal", () => {
    expect(outcomeOf("bot.share_refused")).toBe("refused");
  });

  test("names an endpoint this deployment would not dial as a refusal", () => {
    expect(outcomeOf("agent.dial_refused")).toBe("refused");
  });

  test("keeps the refusals that were already named", () => {
    for (const eventType of [
      "computer.action_refused",
      "component.refused",
      "component.function_refused",
      "mcp.call_rejected",
      "mcp.callback_refused",
      "routines.dispatch_refused",
    ]) {
      expect(outcomeOf(eventType)).toBe("refused");
    }
  });

  test("tells a hop that never landed from one that was refused", () => {
    // Nothing was refused: the hop was accepted, tried, and ran out of attempts.
    expect(outcomeOf("agent.handoff_failed")).toBe("did-not-happen");
    // And a question that reached nobody, which nothing else anywhere records.
    expect(outcomeOf("agent.escalation_failed")).toBe("did-not-happen");
    expect(outcomeOf("computer.action_failed")).toBe("did-not-happen");
    expect(outcomeOf("agent.stream_stalled")).toBe("did-not-happen");
  });

  /*
   * The two acting surfaces have to answer this the same way.
   *
   * A browser action that was permitted and then failed was already drawn as "Did not happen". The
   * same shape on the other two surfaces — a tool call the vendor did not complete, a component read
   * that broke — fell through to "Allowed", which is what the page says about a call that worked.
   */
  test("tells a permitted call that failed from one that went through", () => {
    // Written by `callTool` after the policy allowed the call and the vendor answered `isError` or
    // the attempt threw. A per-person connector fails here on every expired refresh token.
    expect(outcomeOf("mcp.call_failed")).toBe("did-not-happen");
    // Granted, attempted, and the read broke. Not a refusal, and not an allowance either.
    expect(outcomeOf("component.function_failed")).toBe("did-not-happen");
    // The surface that already got this right, kept here so the three cannot drift apart again.
    expect(outcomeOf("computer.action_failed")).toBe("did-not-happen");
  });

  test("a Windows VM left behind reads, for every payload the server writes, as it came out", () => {
    // Payloads as the server writes them (machines/operations.ts `removeRecorded`): the first failed
    // removal carries `error`; a removal that worked (even on the first try) or a VM found gone after an
    // earlier failure carries `outcome` "removed" or "gone".
    // `personId` is there when a person was recorded, `organizationId` when the organization is gone.
    const base = { computer: "windows", vm: "vm-1" };
    const rows: [string, Record<string, unknown>, AuditOutcome][] = [
      [
        "computer.windows_left_behind",
        { ...base, error: "the cloud refused" },
        "did-not-happen",
      ],
      [
        "computer.windows_left_behind",
        { ...base, personId: "u-1", error: "x" },
        "did-not-happen",
      ],
      [
        "computer.windows_left_behind",
        { ...base, organizationId: "o-1", error: "x" },
        "did-not-happen",
      ],
      [
        "computer.windows_left_behind_removed",
        { ...base, outcome: "removed" },
        "allowed",
      ],
      [
        "computer.windows_left_behind_removed",
        { ...base, outcome: "gone" },
        "allowed",
      ],
      [
        "computer.windows_left_behind_removed",
        { ...base, personId: "u-1", outcome: "gone" },
        "allowed",
      ],
      [
        "computer.windows_left_behind_removed",
        { ...base, organizationId: "o-1", outcome: "removed" },
        "allowed",
      ],
    ];
    for (const [eventType, payload, expected] of rows)
      expect(outcomeOf({ eventType, payload })).toBe(expected);
  });

  test("the two left-behind events share the action's words and differ in the type filter's", () => {
    // Event words say what was asked for, so both read the same beside their Decision; the type
    // filter lists one entry per type, and its own words must tell the two entries apart.
    expect(auditEventWords("computer.windows_left_behind")).toBe(
      auditEventWords("computer.windows_left_behind_removed"),
    );
    expect(auditTypeWords("computer.windows_left_behind")).not.toBe(
      auditTypeWords("computer.windows_left_behind_removed"),
    );
  });

  test("a failed call is not filed as something this deployment refused", () => {
    // The other wrong answer. Nothing was forbidden on either row, and filing a broken call as a
    // policy event teaches a reader to distrust the policy events that are real.
    expect(outcomeOf("mcp.call_failed")).not.toBe("refused");
    expect(outcomeOf("component.function_failed")).not.toBe("refused");
  });

  test("still calls something that went through allowed", () => {
    for (const eventType of [
      "computer.action_allowed",
      "mcp.call_succeeded",
      "agent.handoff_delivered",
      "agent.escalated",
      "credential.created",
      "session.signed_in",
    ]) {
      expect(outcomeOf(eventType)).toBe("allowed");
    }
  });

  test("does not call an unknown row a refusal", () => {
    // The fallback has to stay open: a row type this build has never heard of is not a refusal, and
    // claiming otherwise would be the same fault in the other direction.
    expect(outcomeOf("something.nobody.has.written.yet")).toBe("allowed");
  });
});

describe("the saved views ask the same question the rows do", () => {
  /*
   * The drift this exists to stop. Two hand-written lists meant a refusal could be drawn correctly
   * on the row and be absent from the view somebody clicks to ask what this deployment refused —
   * which is the harder failure to notice, because the view is not empty, it is just short.
   */
  test("Blocked filters by every event type drawn as a refusal", () => {
    const filtered = eventTypeFilter(REFUSED_EVENT_TYPES)
      .replace("?eventType=", "")
      .split(",");

    expect(filtered).toEqual([...REFUSED_EVENT_TYPES]);
    for (const eventType of filtered) {
      expect(outcomeOf(eventType)).toBe("refused");
    }
  });

  test("Did not happen filters by every event type drawn that way", () => {
    const filtered = eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)
      .replace("?eventType=", "")
      .split(",");

    expect(filtered).toEqual([...DID_NOT_HAPPEN_EVENT_TYPES]);
    for (const eventType of filtered) {
      expect(outcomeOf(eventType)).toBe("did-not-happen");
    }
  });

  /*
   * The half of the failure that is harder to see. A row drawn in the wrong colour is at least on
   * the page; a row missing from this view is absent from the answer to "what did not happen here",
   * and the view is not empty, it is just short.
   */
  test("Did not happen names the calls that were permitted and failed", () => {
    const filtered = eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)
      .replace("?eventType=", "")
      .split(",");

    expect(filtered).toContain("mcp.call_failed");
    expect(filtered).toContain("component.function_failed");
  });

  test("a change to a person's memory is drawn as it ended: refused, failed or done", () => {
    const row = (eventType: string, outcome: string) => ({
      eventType,
      payload: { outcome },
    });
    expect(outcomeOf(row("memory.remembered", "refused"))).toBe("refused");
    expect(outcomeOf(row("memory.forgotten", "refused"))).toBe("refused");
    expect(outcomeOf(row("memory.imported", "failed"))).toBe("did-not-happen");
    expect(outcomeOf(row("memory.remembered", "waiting_for_review"))).toBe(
      "allowed",
    );
    expect(outcomeOf(row("memory.declined", "declined"))).toBe("allowed");
  });

  test("no event type is in both families", () => {
    const refused = new Set<string>(REFUSED_EVENT_TYPES);
    for (const eventType of DID_NOT_HAPPEN_EVENT_TYPES) {
      expect(refused.has(eventType)).toBe(false);
    }
  });
});
