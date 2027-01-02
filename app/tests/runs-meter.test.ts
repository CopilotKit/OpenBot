import { expect, test } from "bun:test";
import { runsMeter } from "@/components/redesign-shell/settings-openers";
import type { PlanStatus } from "@/lib/plan/queries";

/*
 * THE PLAN ENTRY'S RING reads billing's own count: the plan read's freeRunsUsed of freeRunsLimit, the
 * count the server holds runs back by. It draws only on the free runs of a plan that is needed, and
 * keeps today's card everywhere else, a server too old to send the count among them. Each case is a
 * shape the plan read answers (api/openapi/organizations.yaml's examples).
 */

const plan = (over: Partial<PlanStatus>): PlanStatus => ({
  required: true,
  status: "free",
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  ...over,
});

test("the ring shows the free runs used, used up included, and nowhere else", () => {
  // OpenBot Cloud, on the free runs.
  expect(
    runsMeter(
      plan({ freeRunsUsedPercent: 42, freeRunsUsed: 212, freeRunsLimit: 500 }),
    ),
  ).toEqual({ used: 212, limit: 500 });
  // Every free run used: a full ring, never past it.
  expect(
    runsMeter(
      plan({
        freeRunsUsedPercent: 100,
        freeRunsUsed: 500,
        freeRunsLimit: 500,
        freeRunsAllowance: 500,
      }),
    ),
  ).toEqual({ used: 500, limit: 500 });
  expect(runsMeter(plan({ freeRunsUsed: 512, freeRunsLimit: 500 }))).toEqual({
    used: 500,
    limit: 500,
  });
  // On the plan: runs aren't counted against a limit, so the card.
  expect(runsMeter(plan({ status: "active" }))).toBeNull();
  // Self-hosted, the personal edition, OpenBot Desktop's own: no plan needed.
  expect(
    runsMeter(
      plan({ required: false, status: "not_required", addCardUrl: null }),
    ),
  ).toBeNull();
  // A server from before the count.
  expect(runsMeter(plan({}))).toBeNull();
  // No allowance to draw against.
  expect(runsMeter(plan({ freeRunsUsed: 0, freeRunsLimit: 0 }))).toBeNull();
  // Nothing read yet.
  expect(runsMeter(undefined)).toBeNull();
});
