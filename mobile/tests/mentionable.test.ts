/**
 * WHOM THE PHONE'S @ OFFERS, THE ONE RULE (shared/mentionable.ts, its copy in src/shared-copy). A shared conversation's
 * @ offered only the Bots already in it, so a Bot the person uses every day couldn't be tagged in. In the new design it
 * offers every Bot the person can use, the ones in it first, never the coordinator's; a Bot in it stays offered even
 * where the person's own list hides it. Today's design keeps the Bots in it, as it always has.
 *
 * Real inputs: the person's Bots and the coordinator as the server answers them (listBots, getChiefOfStaff).
 */
import { describe, expect, test } from "bun:test";
import { coordinatorBotIds, showsBot } from "../src/coordinator";
import { mentionableIds } from "../src/shared-copy/mentionable";

const CHIEF = "agent_1f0c9a7e-5b2d-4e8f-9a1b-2c3d4e5f6a7b";
const SALES = "agent_0c5f1f8e-6c2a-4a2b-9d7e-1f2a3b4c5d6e";
const RESEARCH = "agent_7d2b6a1c-3e4f-4a5b-8c9d-0e1f2a3b4c5d";
const GENERAL = "agent_5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const usable = [
  { id: GENERAL },
  { id: SALES },
  { id: RESEARCH },
  { id: CHIEF },
];
const coordinator = coordinatorBotIds({
  botId: CHIEF,
  builtIn: true,
  builtInBotId: CHIEF,
});

describe("the phone's @ list", () => {
  test("offers every Bot the person can use in the new design, never the coordinator's, and only those in it before", () => {
    const shows = (id: string) => showsBot(id, true, coordinator);
    expect(
      mentionableIds({ usable, inIt: [SALES], shows, anyBot: true }),
    ).toEqual([GENERAL, SALES, RESEARCH]);
    // The coordinator's Bot, in a conversation already, is still offered there.
    expect(
      mentionableIds({ usable, inIt: [CHIEF], shows, anyBot: true }),
    ).toEqual([GENERAL, SALES, RESEARCH, CHIEF]);
    // Today's design, or before the person's Bots are read: the Bots in it.
    const before = (id: string) => showsBot(id, false, coordinator);
    expect(
      mentionableIds({ usable, inIt: [SALES], shows: before, anyBot: false }),
    ).toEqual([SALES]);
    expect(
      mentionableIds({ usable: undefined, inIt: [SALES], shows, anyBot: true }),
    ).toEqual([SALES]);
  });
});
