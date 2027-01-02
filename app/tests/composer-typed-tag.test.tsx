import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { sendScope } from "@/lib/main-chat/send-scope";
import { settleReactWork } from "./settle-react-work";

/*
 * A BOT TAGGED BY TYPING ITS NAME IS TAGGED, as one picked from the @ list is.
 *
 * The design reads a tag from the words (prototype `tagsIn`, `mentionParts`): "@Knowledge" typed in a
 * subthread the person drives says "Add to this subthread · Knowledge", and Send brings Knowledge in
 * to answer there. The server reads a sent message the same way (shared/mention-words.ts
 * `botsTagged`). FOUND AGAINST THE DESIGN: the box told its screen only of Bots picked as chips, so a
 * typed name was an ordinary message to the subthread's own Bot, and Knowledge never joined.
 *
 * Real: the composer and its editor, the one rule for a tag, the subthread's send scope.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const LEDGER = { id: "ledger", name: "Ledger", avatarSeed: "L" };
const KNOWLEDGE = { id: "knowledge", name: "Knowledge", avatarSeed: "K" };
const SALES_OPS = { id: "sales-ops", name: "Sales Ops", avatarSeed: "S" };
const SUBTHREAD = { kind: "subthread" as const, lead: "ledger", partners: [] };

/** What the box tells its screen is tagged, for these words typed in it. */
async function taggedFor(
  words: string,
  agents: readonly { id: string; name: string; avatarSeed: string }[] = [
    LEDGER,
    KNOWLEDGE,
    SALES_OPS,
  ],
) {
  const told: (readonly string[])[] = [];
  render(
    <Composer
      agents={agents}
      initialValue={words}
      mentionButton
      mentionLabel="Mention a Bot"
      onTaggedChange={(ids) => told.push(ids)}
    />,
  );
  await waitFor(() => expect(told.length).toBeGreaterThan(0));
  await settleReactWork();
  return told.at(-1) ?? [];
}

test("a Bot's name typed with @ in a subthread tags it, and Send adds it to the subthread", async () => {
  const tagged = await taggedFor("@Knowledge which deals slipped this week?");
  expect(tagged).toEqual(["knowledge"]);
  expect(sendScope(SUBTHREAD, tagged)).toEqual({
    action: "add",
    botIds: ["knowledge"],
  });
});

test("a typed name of several words is the Bot called that, in the order typed", async () => {
  expect(await taggedFor("@Sales Ops and @Knowledge, compare them")).toEqual([
    "sales-ops",
    "knowledge",
  ]);
});

test("words that only look like a tag tag nobody: an address, a longer word, a name no Bot has", async () => {
  expect(
    await taggedFor("mail ana@Knowledge.com about @Knowledgebase and @Finance"),
  ).toEqual([]);
});

test("a name two of the Bots share tags nobody: which one is for the person to say", async () => {
  expect(
    await taggedFor("@Knowledge check this", [
      LEDGER,
      KNOWLEDGE,
      { id: "knowledge-2", name: "Knowledge", avatarSeed: "K2" },
    ]),
  ).toEqual([]);
});
