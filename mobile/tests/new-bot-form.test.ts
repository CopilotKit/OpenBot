/**
 * New Bot in the new design makes the Bot the web app makes (src/new-bot-form.ts): the same rules and words, read from
 * shared/new-bot.ts through the phone's copy, the same first finish, and the same palette. What it sends through the
 * real client is in tests/with-packages/new-bot-apps.check.ts.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FINISHES as webFinishes } from "../../tokens/src/finishes";
import { FINISHES } from "../src/finishes";
import {
  finishPickerLabel,
  firstFreeFinish,
  newBotRequest,
  PICKER_FINISHES,
} from "../src/new-bot-form";

test("the phone's copy of New Bot's rules is shared/new-bot.ts word for word", () => {
  const shared = readFileSync(
    new URL("../../shared/new-bot.ts", import.meta.url),
    "utf8",
  );
  const copy = readFileSync(
    new URL("../src/shared-copy/new-bot.ts", import.meta.url),
    "utf8",
  );
  expect(copy.endsWith(shared)).toBe(true);
});

test("the palette offers the web app's 16 finishes, in its order, under its names", () => {
  expect(PICKER_FINISHES.map((finish) => finish.name)).toEqual(
    webFinishes.map((finish) => finish.name),
  );
  expect(PICKER_FINISHES).toHaveLength(16);
  expect(finishPickerLabel(FINISHES[1] as (typeof FINISHES)[number])).toBe(
    "Choose orb color, Coral",
  );
});

test("a new Bot starts in the first colour none of the person's Bots has, as on the web", () => {
  const colours = FINISHES.filter((finish) => !finish.finish).map(
    (finish) => finish.name,
  );
  expect(colours).toHaveLength(11);
  expect(firstFreeFinish([])).toBe("ruby");
  expect(
    firstFreeFinish([
      { avatarSeed: "a", finish: "ruby" },
      { avatarSeed: "b", finish: "red" },
      { avatarSeed: "c", finish: "gold" },
    ]),
  ).toBe("orange");
  // Every colour taken: the colours in turn, by how many Bots there are.
  const every = colours.map((finish, i) => ({ avatarSeed: `s${i}`, finish }));
  expect(firstFreeFinish(every)).toBe(colours[every.length % 11]);
  expect(
    firstFreeFinish([...every, { avatarSeed: "x", finish: "white" }]),
  ).toBe(colours[12 % 11]);
});

test("a name is required, tidied and not one of the person's, whatever its case", () => {
  const draft = { instructions: "", finish: "ruby" as const };
  expect(newBotRequest({ ...draft, name: "   " }, []).errors).toEqual({
    name: "Give your Bot a name.",
  });
  expect(
    newBotRequest({ ...draft, name: "RESEARCH" }, [{ name: "Research" }])
      .errors,
  ).toEqual({ name: "That name is in use. Choose a different one." });
  expect(
    newBotRequest({ ...draft, name: " Research\n desk " }, []).request?.name,
  ).toBe("Research desk");
  // The name takes 80 characters, as the server counts them, and refuses one more.
  expect(newBotRequest({ ...draft, name: "🤖".repeat(80) }, []).errors).toEqual(
    {},
  );
  expect(newBotRequest({ ...draft, name: "🤖".repeat(81) }, []).errors).toEqual(
    { name: "Name must be 80 characters or fewer." },
  );
});
