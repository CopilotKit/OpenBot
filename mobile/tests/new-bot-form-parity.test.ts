/**
 * New Bot on the phone (src/new-bot-form.ts) offers the web app's finishes and starts a Bot in the one the web app
 * would (app/src/components/bots/finish-picker.tsx), and leaves out the same always-on app
 * (app/src/lib/connections/rows.ts), read against the web app's own functions on real lists of a person's Bots.
 */
import { expect, test } from "bun:test";
import * as picker from "../../app/src/components/bots/finish-picker";
import { ALWAYS_ON_APP as WEB_ALWAYS_ON_APP } from "../../app/src/lib/connections/rows";
import * as phone from "../src/new-bot-form";

test("the palette offers the same finishes, in the same order, named the same", () => {
  expect(phone.PICKER_FINISHES.map((finish) => finish.name)).toEqual(
    picker.PICKER_FINISHES.map((finish) => finish.name),
  );
  phone.PICKER_FINISHES.forEach((finish, index) => {
    const web = picker.PICKER_FINISHES[index];
    if (!web) throw new Error(`The web app has no finish at ${index}.`);
    expect(phone.finishPickerLabel(finish)).toBe(picker.finishPickerLabel(web));
  });
});

test("a new Bot starts in the finish the web app would start it in", () => {
  const seeds = [
    "bot_01JH8Q2Z",
    "bot_sales",
    "bot_research",
    "bot_finance",
    "f3c1e7a0-8d2b-4c55-9b1e-2a6f0d9c4b11",
    "bot_ops",
    "bot_legal",
    "bot_hr",
    "bot_support",
    "bot_design",
    "bot_eng",
    "bot_marketing",
  ];
  const lists = [
    // Nobody's made a Bot yet.
    [],
    // Drawn from their seeds alone, as Bots made before finishes.
    seeds.slice(0, 3).map((avatarSeed) => ({ avatarSeed, finish: null })),
    // Saved finishes, a metal, Marble, and one this app doesn't know, which draws from its seed.
    [
      { avatarSeed: seeds[0] as string, finish: "ruby" },
      { avatarSeed: seeds[1] as string, finish: "red" },
      { avatarSeed: seeds[2] as string, finish: "gold" },
      { avatarSeed: seeds[3] as string, finish: "white" },
      { avatarSeed: seeds[4] as string, finish: "aurora" },
    ],
    // Every colour taken: the colours in turn, by how many Bots there are.
    phone.PICKER_FINISHES.filter((finish) => !finish.finish).map(
      (finish, index) => ({
        avatarSeed: seeds[index % seeds.length] as string,
        finish: finish.name,
      }),
    ),
    seeds.map((avatarSeed, index) => ({
      avatarSeed,
      finish: phone.PICKER_FINISHES[index % phone.PICKER_FINISHES.length]?.name,
    })),
  ];
  for (const bots of lists)
    expect(phone.firstFreeFinish(bots)).toBe(picker.firstFreeFinish(bots));
});

test("the app every Bot has on is the web app's", () => {
  expect(phone.ALWAYS_ON_APP).toBe(WEB_ALWAYS_ON_APP);
});
