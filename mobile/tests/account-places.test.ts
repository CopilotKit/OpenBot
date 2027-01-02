/**
 * Billing's pill and who sees Admin settings, on every plan standing and role the server sends (api/openapi
 * OrganizationPlan `status`, the organization's `role`), as shared/account-places.ts rules them for both apps.
 */
import { expect, test } from "bun:test";
import {
  administers,
  billsOrganization,
  invitationsWaiting,
  planPill,
} from "../src/shared-copy/account-places";

test("Billing's pill says where the plan stands, and nothing where no plan is needed or it couldn't be read", () => {
  const required = (status: string, freeRunsAllowance?: number) => ({
    required: true,
    status,
    ...(freeRunsAllowance === undefined ? {} : { freeRunsAllowance }),
  });
  expect(planPill(required("free"))).toBe("Free trial");
  expect(planPill(required("trialing"))).toBe("Free trial");
  expect(planPill(required("active"))).toBe("Active");
  expect(planPill(required("past_due"))).toBe("Payment failed");
  expect(planPill(required("none", 50))).toBe("Trial ended");
  expect(planPill(required("none"))).toBe("No plan yet");
  expect(planPill(required("unknown"))).toBe(null);
  expect(planPill({ required: false, status: "not_required" })).toBe(null);
  expect(planPill(undefined)).toBe(null);
  expect(billsOrganization({ required: false, status: "not_required" })).toBe(
    false,
  );
  expect(billsOrganization(required("none"))).toBe(true);
});

test("Admin settings is an owner's and an admin's alone, and the count is said in words", () => {
  expect(
    ["owner", "admin", "member", "guest", undefined].map(administers),
  ).toEqual([true, true, false, false, false]);
  expect(invitationsWaiting(1)).toBe("1 invitation waiting");
  expect(invitationsWaiting(3)).toBe("3 invitations waiting");
});
