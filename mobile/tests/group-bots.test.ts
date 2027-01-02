/**
 * A group's details on the phone list every Bot in it for everyone in it (src/group-bots.ts), as the web app's People
 * panel does, and open only those the person may use.
 *
 * Found in end-to-end (1.5): a member of a plain group never saw another member's private General Assistant by name,
 * and its row opened a Bot page the member can't use. The members list now names every Bot with `canUse`, as the
 * server's own test of it answers: Avery's private Bot false, a public one true. A server before `canUse` lists only
 * the Bots the person may use, and every row opens as it always did.
 */
import { expect, test } from "bun:test";
import type { Bot, ConversationMember } from "../src/api/generated/model";
import { groupBotsOf } from "../src/group-bots";

const BOT_IDS = ["assistant", "knowledge"];
/** The members list Jordan reads, as the server answers it. */
const TO_JORDAN: ConversationMember[] = [
  {
    kind: "bot",
    id: "assistant",
    name: "General Assistant",
    avatarSeed: "ga",
    canUse: false,
  },
  { kind: "bot", id: "knowledge", name: "Knowledge", canUse: true },
  {
    kind: "person",
    id: "avery",
    name: "Avery",
    email: "avery@example.test",
    creator: true,
  },
  {
    kind: "person",
    id: "jordan",
    name: "Jordan",
    email: "jordan@example.test",
    creator: false,
  },
];
/** Jordan's own list of Bots: the public one only. */
const JORDANS = [
  { id: "knowledge", name: "Knowledge", avatarSeed: "k", title: "Finds it" },
] as Bot[];

test("a member sees another member's private Bot by its own name and orb, and only the Bots they may use open", () => {
  expect(groupBotsOf(BOT_IDS, TO_JORDAN, JORDANS)).toEqual([
    {
      id: "assistant",
      name: "General Assistant",
      seed: "ga",
      finish: undefined,
      opens: false,
    },
    {
      id: "knowledge",
      name: "Knowledge",
      seed: "k",
      finish: undefined,
      title: "Finds it",
      opens: true,
    },
  ]);
});

test("against a server before canUse, every Bot opens as it always did", () => {
  const older = TO_JORDAN.filter((member) => member.id !== "assistant").map(
    ({ canUse: _canUse, ...member }) => member,
  );
  expect(
    groupBotsOf(["knowledge"], older, JORDANS).map((bot) => bot.opens),
  ).toEqual([true]);
});
