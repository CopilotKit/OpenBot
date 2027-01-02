import { describe, expect, test } from "bun:test";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import {
  asked,
  at,
  BILLING_WORLDS,
  billing,
  fakeServerForEveryTest,
  late,
  locked,
  ORG,
  openApp,
  plan,
  settled,
  shows,
  state,
  walkEveryBillingPage,
  world,
} from "./billing-every-page-walk";

/*
 * A FAILED PAYMENT IS SAID ON EVERY PAGE, AND A LOCKED PLAN STANDS IN FOR NONE OF THEM.
 *
 * The app as it ships against a fake of OpenBot's API (billing-every-page-walk.tsx). Every page behind
 * sign-in is walked in today's design here, and in the new design in
 * billing-every-page-redesign.test.tsx, side by side.
 */

fakeServerForEveryTest();

describe("every page, in today's design", () => {
  test.each(BILLING_WORLDS)(
    "%s: the bar is there once, and the page asked for opens",
    (_what, licensed, said) => walkEveryBillingPage("today", licensed, said),
    600_000,
  );
});

describe("who is stopped", () => {
  test.each([
    ["an organization's plan", false, "admin"],
    ["an organization's plan", false, "member"],
    ["a license of the company's own", true, "admin"],
    ["a license of the company's own", true, "member"],
  ] as const)(
    "locked, on %s (licensed: %p), read by %s: nothing can be sent, and it goes on by itself once it is paid",
    async (_what, licensed, role) => {
      const pays = role === "admin";
      const seen = pays ? {} : { canPay: false, billingUrl: null };
      Object.assign(world, {
        licensed,
        role,
        plan: licensed ? 404 : plan({ status: "past_due" }),
        billing: locked(seen),
      });
      const app = openApp();
      await shows(app, "locked");
      // The message box's place says why, and an admin has the way to pay in it as well.
      const note = await app.findByRole("note", {}, { timeout: 5_000 });
      expect(app.queryByRole("textbox")).toBeNull();
      expect(within(note).queryAllByRole("link")).toHaveLength(pays ? 1 : 0);
      expect(
        within(app.bars()[0] as HTMLElement).queryAllByRole("link"),
      ).toHaveLength(pays ? 1 : 0);
      // One word on it: the plan's own bar says nothing beside it.
      expect(app.queryByRole("complementary", { name: "Plan" })).toBeNull();
      act(() => void expect(stopIfNeedsCard()).toBeTrue());
      await app.findByRole("dialog");
      fireEvent.click(
        app.getByRole("button", { name: pays ? "Not now" : "Got it" }),
      );
      await waitFor(() => expect(app.queryByRole("dialog")).toBeNull());

      // Paid, by whoever paid: nobody loads the page again.
      world.billing = billing({
        ...seen,
        status: licensed ? "paid" : "none",
        asOf: at(0.01),
      });
      if (!licensed) world.plan = plan();
      fireEvent(window, new Event("focus"));
      await waitFor(() => expect(app.bars()).toHaveLength(0), {
        timeout: 5_000,
      });
      await app.findByRole("textbox", {}, { timeout: 5_000 });
      expect(app.queryByRole("note")).toBeNull();
      expect(stopIfNeedsCard()).toBeFalse();
    },
    30_000,
  );

  test("what somebody has typed when it locks is there again once it is paid", async () => {
    const app = openApp();
    const box = await app.findByRole("textbox", {}, { timeout: 5_000 });
    await settled(app);
    box.focus();
    await act(async () => {
      document.execCommand?.("insertText", false, "Draft the Q3 note");
      if (!box.textContent) box.textContent = "Draft the Q3 note";
      fireEvent.input(box);
    });
    world.billing = locked();
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["licence", "billing"] }),
    );
    await shows(app, "locked");
    expect(app.queryByRole("textbox")).toBeNull();
    world.billing = billing({ asOf: at(0.01) });
    fireEvent(window, new Event("focus"));
    const again = await app.findByRole("textbox", {}, { timeout: 5_000 });
    expect(again.textContent).toContain("Draft the Q3 note");
  }, 30_000);

  test.each([
    ["the plan alone says the payment failed", late(), "past_due"],
    [
      "there is no day from the server",
      late({
        daysUntilLock: null,
        locksAt: null,
        since: null,
        noticeDue: true,
      }),
      "past_due",
    ],
    ["the plan hasn't heard yet", late(), "active"],
  ] as const)(
    "in the days there are to pay everything runs, with the warning and no other: %s",
    async (_what, answers, status) => {
      world.billing = answers;
      world.plan = plan({ status, addCardUrl: "/api/auth/hosted/checkout" });
      const app = openApp();
      await shows(app, "payment_failed");
      await app.findByRole("textbox", {}, { timeout: 5_000 });
      expect(app.queryByRole("complementary", { name: "Plan" })).toBeNull();
      expect(app.queryByRole("dialog")).toBeNull();
      expect(stopIfNeedsCard()).toBeFalse();
      expect(stopIfReadOnly()).toBeFalse();
    },
    30_000,
  );

  // Our own people are billed and stopped as everybody is.
  test("somebody of CopilotKit's own is told and stopped like everybody", async () => {
    world.email = "priya@copilotkit.ai";
    world.billing = locked();
    const app = openApp();
    await shows(app, "locked");
    expect(stopIfReadOnly()).toBeTrue();
  }, 30_000);
});

describe("nobody is warned or stopped", () => {
  const FREE = plan({ status: "free", freeRunsUsedPercent: 10 });
  test.each([
    [
      "a license we cut for a year or for a network with no way out",
      { licensed: true, plan: 404, billing: billing({ billingUrl: null }) },
      true,
    ],
    [
      "a trial from before the plan, which can be paid for",
      { licensed: true, plan: 404, billing: billing() },
      true,
    ],
    [
      "OpenBot Desktop's own",
      { licensed: false, plan: 404, billing: locked() },
      false,
    ],
    [
      "an organization that never had a plan, on its free runs",
      { licensed: false, plan: FREE, billing: billing() },
      true,
    ],
    [
      "a state this app doesn't know",
      {
        licensed: false,
        plan: plan(),
        billing: billing({ status: "on_hold" }),
      },
      true,
    ],
    [
      "a billing read that fails",
      { licensed: false, plan: plan({ status: "past_due" }), billing: 500 },
      true,
    ],
    [
      "a billing read that fails on a license",
      { licensed: true, plan: 404, billing: 500 },
      true,
    ],
    ["both reads failing", { licensed: false, plan: 500, billing: 500 }, false],
  ] as const)(
    "%s",
    async (_what, given, asks) => {
      Object.assign(world, given);
      const app = openApp();
      await app.findByRole("textbox", {}, { timeout: 10_000 });
      await settled(app);
      if (asks) await waitFor(() => expect(asked).toContain(`${ORG}/billing`));
      else expect(asked).not.toContain(`${ORG}/billing`);
      await settled(app);
      expect(app.bars()).toHaveLength(0);
      expect(app.queryByRole("textbox")).not.toBeNull();
      expect(stopIfNeedsCard()).toBeFalse();
      expect(stopIfReadOnly()).toBeFalse();
    },
    30_000,
  );

  test("the last good answer stays when a later read fails: locked stays locked, and running stays running", async () => {
    world.billing = locked();
    const app = openApp();
    await shows(app, "locked");
    const reads = () => asked.filter((path) => path === `${ORG}/billing`);
    const before = reads().length;
    world.billing = 500;
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(reads().length).toBeGreaterThan(before));
    await settled(app);
    expect(state(app)).toBe("locked");
  }, 30_000);
});
