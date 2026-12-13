import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isPhoenixFrame } from "./phoenix-frame";

setDefaultTimeout(15_000);

/**
 * EVERY FAKE SERVER HERE PASSES OVER A FRAME THAT IS NOT A PHOENIX FRAME. The fakes answer every
 * socket the app opens with the Intelligence gateway's Phoenix protocol, the conversation events
 * socket too, and the app sends that socket a JSON object (`conversationView`, api/asyncapi.yaml).
 * On 13 Dec 2026 a fake that read every frame as `[joinRef, ref, topic, event, payload]` threw on it
 * and failed the memory soak, and 18 other fakes were built the same way. A new fake that reads a
 * Phoenix frame without asking `isPhoenixFrame` first fails here, before it fails in a browser.
 */
const TESTS = import.meta.dir;
const PARSES_PHOENIX = /const \[joinRef, ref, topic/;

describe("the fake servers' Phoenix frames", () => {
  test("every fake that reads a Phoenix frame asks isPhoenixFrame first", () => {
    const unguarded = readdirSync(TESTS)
      .filter((name) => /\.(ts|tsx)$/.test(name))
      .filter((name) => {
        const text = readFileSync(join(TESTS, name), "utf8");
        if (!PARSES_PHOENIX.test(text)) return false;
        const parses = text.match(new RegExp(PARSES_PHOENIX.source, "g")) ?? [];
        const guards =
          text.match(/if \(!isPhoenixFrame\(message\)\) return;/g) ?? [];
        return guards.length < parses.length;
      });
    expect(unguarded).toEqual([]);
  });

  test("a Phoenix frame is one, and the app's conversationView and anything unreadable are not", () => {
    expect(
      isPhoenixFrame(JSON.stringify(["1", "1", "thread:t", "phx_join", {}])),
    ).toBe(true);
    expect(
      isPhoenixFrame(
        JSON.stringify({
          type: "conversationView",
          conversationIds: ["c_1"],
          visible: true,
        }),
      ),
    ).toBe(false);
    expect(isPhoenixFrame("not json")).toBe(false);
    expect(
      isPhoenixFrame(
        Buffer.from(JSON.stringify([null, null, "phoenix", "heartbeat", {}])),
      ),
    ).toBe(true);
  });
});
