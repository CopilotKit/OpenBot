import { expect, test } from "bun:test";
import { type AuditEvent, startedByText } from "@/components/audit/audit-cells";

const event = (
  over: Partial<AuditEvent> & {
    conversation?: { id: string; name: string | null };
  },
): AuditEvent =>
  ({
    id: "e1",
    actorUserId: "ana",
    initiatorKind: "person",
    eventType: "mcp.call_succeeded",
    targetType: "mcp_tool",
    targetId: "web/search",
    payload: {},
    createdAt: "2026-12-02T10:00:00Z",
    startedBy: "Ana",
    ...over,
  }) as AuditEvent;

test("a row from a shared conversation says who it worked for and who asked", () => {
  expect(
    startedByText(
      event({ conversation: { id: "c1", name: "Launch plan" } }),
      (id) => id,
    ),
  ).toBe("For Launch plan, asked by Ana");
  expect(
    startedByText(
      event({ conversation: { id: "c1", name: null } }),
      (id) => id,
    ),
  ).toBe("For a shared conversation, asked by Ana");
});

test("a row from anywhere else is unchanged", () => {
  expect(startedByText(event({}), (id) => id)).toBe("Ana");
});
