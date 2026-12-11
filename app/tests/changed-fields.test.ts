import { expect, test } from "bun:test";
import { changedFields } from "@/lib/changed-fields";

/*
 * Every edit form saves through changedFields: only what the person changed since the form opened is
 * sent, never a field it opened with and left alone. A stale form that sends an untouched field
 * writes its old value back over a newer one saved in another tab (a rename put a routine's old
 * time back).
 */

test("a save sends only the fields changed since the form opened", () => {
  const opened = {
    title: "Morning leads",
    instruction: "Send me a summary of yesterday's new leads",
    cron: "0 9 * * 1-5",
    timezone: "Europe/Madrid",
  };
  // Renamed only. Whatever the routine says now elsewhere, the time is not sent.
  expect(changedFields(opened, { ...opened, title: "Leads at ten" })).toEqual({
    title: "Leads at ten",
  });
  // Nothing changed is nothing to send.
  expect(changedFields(opened, { ...opened })).toEqual({});
  // A field the form doesn't edit (a goal's routine has no What to do) is never sent.
  expect(
    changedFields(opened, {
      ...opened,
      instruction: undefined,
      cron: "0 10 * * 1-5",
    }),
  ).toEqual({ cron: "0 10 * * 1-5" });
  // Emptied is a change: an empty name is sent.
  expect(changedFields(opened, { ...opened, title: "" })).toEqual({
    title: "",
  });
});

test("lists and objects rebuilt with the same entries are no change", () => {
  const opened = {
    name: "Lead Desk",
    tools: ["gmail", "calendar"],
    limits: { daily: 20, perRun: 5 },
    note: null as string | null,
  };
  expect(
    changedFields(opened, {
      name: "Lead Desk",
      tools: ["gmail", "calendar"],
      limits: { perRun: 5, daily: 20 },
      note: null,
    }),
  ).toEqual({});
  expect(
    changedFields(opened, { ...opened, tools: ["calendar", "gmail"] }),
  ).toEqual({ tools: ["calendar", "gmail"] });
  expect(
    changedFields(opened, { ...opened, limits: { daily: 20, perRun: 6 } }),
  ).toEqual({ limits: { daily: 20, perRun: 6 } });
  expect(changedFields(opened, { ...opened, note: "" })).toEqual({ note: "" });
});
