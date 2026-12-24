/**
 * Every count on a Bot's Overview reads as a count a person says: "No skills", "1 skill", "3 skills",
 * never "0 determined" or "0 routines · 0 triggers".
 *
 * Regression, 17 Dec 2026: a new Bot's Skills row read "0 determined". The same class (a zero or a
 * one said as the code holds it) is checked here for every count the Overview shows.
 */
import { expect, test } from "bun:test";
import {
  connectorsNote,
  connectorsValue,
  routinesNote,
  routinesValue,
  skillsValue,
} from "@/lib/bot-admin/overview-words";

const connector = (askFirst: number) => ({ counts: { askFirst } });

test("skills say how many, pluralised, and none as No skills", () => {
  expect(skillsValue(0, null)).toBe("No skills");
  expect(skillsValue(0, 0)).toBe("No skills");
  expect(skillsValue(1, null)).toBe("1 skill");
  expect(skillsValue(0, 1)).toBe("1 skill");
  expect(skillsValue(2, 1)).toBe("3 skills");
});

test("routines and triggers leave out a kind it has none of", () => {
  expect(routinesValue([])).toBe("No routines or triggers");
  // The line under it never says "none" a second time.
  expect(routinesNote([])).toBe("Work it starts by itself.");
  expect(routinesNote([{ state: "on" }, { state: "paused" }])).toBe("1 paused");
  expect(routinesValue([{ kind: "routine" }])).toBe("1 routine");
  expect(routinesValue([{ kind: "trigger" }])).toBe("1 trigger");
  expect(
    routinesValue([
      { kind: "routine" },
      { kind: "goal" },
      { kind: "event_wake_up" },
    ]),
  ).toBe("2 routines · 1 trigger");
});

test("apps and the actions that ask first are pluralised", () => {
  expect(connectorsValue([])).toBe("No connectors");
  expect(connectorsValue([connector(0)])).toBe("1 connector");
  expect(connectorsValue([connector(0), connector(0)])).toBe("2 connectors");
  expect(connectorsNote([connector(0)])).toBe("No action asks first");
  expect(connectorsNote([connector(1)])).toBe("1 action asks first");
  expect(connectorsNote([connector(1), connector(2)])).toBe(
    "3 actions ask first",
  );
});

test("no count on the Overview starts with 0", () => {
  for (const said of [
    skillsValue(0, 0),
    routinesValue([]),
    connectorsValue([]),
    connectorsNote([connector(0)]),
  ])
    expect(said).not.toMatch(/^0\b|\b0 /);
});
