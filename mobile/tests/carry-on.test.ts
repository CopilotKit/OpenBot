/**
 * The phone's app cards carrying the Bot on once their apps are ready, as the web app's do: by the server, with nothing
 * sent in the person's name. Found in dogfooding, 8 Dec (Jerel): connecting Slack from the Bot's card put "Slack is
 * ready now. Please carry on." in the conversation as his message, and he had typed nothing.
 */
import { expect, test } from "bun:test";
import { carryOnMessage } from "../src/app-access";
import { CarryOnGroup, noteBlocked } from "../src/carry-on";

/** Two cards of one reply, seen blocked, which both become ready: the set carries on once. */
async function bothReady(group: CarryOnGroup) {
  const reply = Math.random().toString(36).slice(2);
  const slack = `${reply}-slack`;
  const gmail = `${reply}-gmail`;
  noteBlocked(slack);
  noteBlocked(gmail);
  const member = (stepId: string, app: string, ready: boolean) => ({
    stepId,
    app,
    ready,
    sawBlocked: true,
    blockedWhenAsked: true,
  });
  group.set("a", member(slack, "Slack", false));
  group.set("b", member(gmail, "Gmail", false));
  group.set("a", member(slack, "Slack", true));
  group.set("b", member(gmail, "Gmail", true));
  // Decided once every card has reported, a microtask later, and the server's answer a moment after.
  await Promise.resolve();
  await new Promise((done) => setTimeout(done, 0));
  return [slack, gmail];
}

test("on a server that carries the Bot on, it is asked once for every card, and nothing is sent as the person", async () => {
  const asked: string[] = [];
  const resumed: { apps: string[]; stepIds: string[] }[] = [];
  const group = new CarryOnGroup();
  group.setAsk((text) => asked.push(text));
  group.setResume(async (apps, stepIds) => {
    resumed.push({ apps, stepIds });
    return true;
  });

  const steps = await bothReady(group);

  expect(resumed).toEqual([{ apps: ["Slack", "Gmail"], stepIds: steps }]);
  expect(asked).toEqual([]);
});

test("on a server released before it, the cards carry on with the message, as before", async () => {
  const asked: string[] = [];
  const group = new CarryOnGroup();
  group.setAsk((text) => asked.push(text));
  group.setResume(async () => {
    throw new Error("Not found");
  });

  await bothReady(group);

  expect(asked).toEqual([carryOnMessage("Slack", "Gmail")]);
});
