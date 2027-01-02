/**
 * Carrying on with the task an app card interrupted, on the phone and in the web app, held to each other: the same
 * cards joining and changing, played to both apps' carry-on groups, must carry the task on at the same moment, once,
 * naming the same apps, and offer Continue under the same card.
 *
 * Each app keeps which cards have carried on for as long as it runs, so every case uses ids of its own.
 */
import { describe, expect, test } from "bun:test";
import * as web from "../../app/src/lib/copilot/carry-on-group";
import * as phone from "../src/carry-on";

type Card =
  | {
      key: string;
      app: string;
      ready: boolean | null;
      sawBlocked: boolean;
      blockedWhenAsked: boolean;
    }
  | { key: string; gone: true };

type Step =
  | { kind: "card"; card: Card }
  | { kind: "continue" }
  | { kind: "settle" };

/** What carrying on did: messages sent as the person, the server's carry-ons, and where Continue is offered. */
type Outcome = {
  sent: string[];
  resumed: { apps: string[]; ids: string[] }[];
  offered: string[][];
};

/** The server carrying the Bot on: refused by a server before it, or answered. */
type Server = "none" | "answers" | "refuses";

const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

async function play(
  side: "phone" | "web",
  prefix: string,
  steps: readonly Step[],
  server: Server,
): Promise<Outcome> {
  const outcome: Outcome = { sent: [], resumed: [], offered: [] };
  const ask = (text: string) => outcome.sent.push(text);
  const resume =
    server === "none"
      ? null
      : async (apps: string[], ids: string[]) => {
          outcome.resumed.push({
            apps,
            ids: ids.map((id) => id.slice(prefix.length)),
          });
          if (server === "refuses") throw new Error("Not on this server.");
          return true;
        };
  const keys = [
    ...new Set(
      steps.flatMap((step) => (step.kind === "card" ? [step.card.key] : [])),
    ),
  ];
  const id = (key: string) => `${prefix}${key}`;
  if (side === "phone") {
    const group = new phone.CarryOnGroup();
    group.setAsk(ask);
    group.setResume(resume);
    for (const step of steps) {
      if (step.kind === "card") {
        const { card } = step;
        group.set(
          card.key,
          "gone" in card
            ? null
            : {
                stepId: id(card.key),
                app: card.app,
                ready: card.ready,
                sawBlocked: card.sawBlocked,
                blockedWhenAsked: card.blockedWhenAsked,
              },
        );
      }
      if (step.kind === "continue") group.carryOn();
      if (step.kind === "settle") {
        await settle();
        outcome.offered.push(keys.filter((key) => group.offers(key)));
      }
    }
  } else {
    const group = new web.CarryOnGroup();
    group.resume = resume;
    for (const step of steps) {
      if (step.kind === "card") {
        const { card } = step;
        group.set(
          card.key,
          "gone" in card
            ? null
            : {
                toolCallId: id(card.key),
                app: card.app,
                ready: card.ready,
                sawBlocked: card.sawBlocked,
                blockedWhenAsked: card.blockedWhenAsked,
              },
          ask,
        );
      }
      if (step.kind === "continue") group.carryOn();
      if (step.kind === "settle") {
        await settle();
        outcome.offered.push(keys.filter((key) => group.view(key).offer));
      }
    }
  }
  await settle();
  return outcome;
}

const card = (
  key: string,
  app: string,
  ready: boolean | null,
  sawBlocked: boolean,
  blockedWhenAsked = true,
): Step => ({
  kind: "card",
  card: { key, app, ready, sawBlocked, blockedWhenAsked },
});
const SETTLE: Step = { kind: "settle" };
const CONTINUE: Step = { kind: "continue" };

const CASES: Record<string, Step[]> = {
  "one card watched going ready carries on by itself": [
    card("a", "Notion", false, true),
    SETTLE,
    card("a", "Notion", true, true),
    SETTLE,
  ],
  "several cards carry on together once the last is ready": [
    card("a", "Notion", false, true),
    card("b", "Slack", false, true),
    card("c", "Granola", false, true),
    SETTLE,
    card("a", "Notion", true, true),
    SETTLE,
    card("b", "Slack", true, true),
    SETTLE,
    card("c", "Granola", true, true),
    SETTLE,
  ],
  "drawn ready, nobody watched: Continue under the last ready card": [
    card("a", "Notion", true, false),
    card("b", "Slack", true, false),
    SETTLE,
    CONTINUE,
    SETTLE,
  ],
  "some ready, one still waiting: Continue, then nothing more": [
    card("a", "Notion", false, true),
    card("b", "Slack", false, false),
    SETTLE,
    card("a", "Notion", true, true),
    SETTLE,
    CONTINUE,
    SETTLE,
    card("b", "Slack", true, true),
    SETTLE,
  ],
  "a ready card the Bot wasn't waiting on offers nothing": [
    card("a", "Notion", true, false, false),
    SETTLE,
    CONTINUE,
    SETTLE,
  ],
  "a card the conversation moved on from leaves": [
    card("a", "Notion", false, true),
    card("b", "Slack", false, true),
    SETTLE,
    { kind: "card", card: { key: "b", gone: true } },
    card("a", "Notion", true, true),
    SETTLE,
  ],
  "carried on once, never again": [
    card("a", "Notion", false, true),
    card("a", "Notion", true, true),
    SETTLE,
    card("a", "Notion", true, false),
    CONTINUE,
    SETTLE,
  ],
};

let made = 0;
describe("carrying on after an app card", () => {
  for (const server of ["none", "answers", "refuses"] as const)
    for (const [name, steps] of Object.entries(CASES))
      test(`${name} (server carrying on: ${server}): the phone does what the web app does`, async () => {
        made += 1;
        const prefix = `case${made}:`;
        expect(await play("phone", prefix, steps, server)).toEqual(
          await play("web", prefix, steps, server),
        );
      });

  test("the cases carry on for real: together, once, and by the server where it can", async () => {
    const steps = CASES[
      "several cards carry on together once the last is ready"
    ] as Step[];
    expect((await play("web", "real-1:", steps, "none")).sent).toEqual([
      "Notion, Slack and Granola are ready now. Please carry on.",
    ]);
    const resumed = await play("web", "real-2:", steps, "answers");
    expect(resumed.sent).toEqual([]);
    expect(resumed.resumed).toEqual([
      { apps: ["Notion", "Slack", "Granola"], ids: ["a", "b", "c"] },
    ]);
    const offered = await play(
      "web",
      "real-3:",
      CASES[
        "drawn ready, nobody watched: Continue under the last ready card"
      ] as Step[],
      "none",
    );
    expect(offered.offered[0]).toEqual(["b"]);
  });

  test("a card that saw its app out of reach, and one that carried on, are remembered the same", async () => {
    for (const side of [phone, web]) {
      expect(side.wasSeenBlocked("remembered-1")).toBe(false);
      side.noteBlocked("remembered-1");
      expect(side.wasSeenBlocked("remembered-1")).toBe(true);
      expect(side.hasCarriedOn("remembered-1")).toBe(false);
    }
    await play(
      "phone",
      "remembered:",
      [card("a", "Notion", false, true), card("a", "Notion", true, true)],
      "none",
    );
    await play(
      "web",
      "remembered:",
      [card("a", "Notion", false, true), card("a", "Notion", true, true)],
      "none",
    );
    expect(phone.hasCarriedOn("remembered:a")).toBe(
      web.hasCarriedOn("remembered:a"),
    );
    expect(phone.hasCarriedOn("remembered:a")).toBe(true);
  });
});
