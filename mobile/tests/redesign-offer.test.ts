import { describe, expect, test } from "bun:test";
import type { Deployment } from "../src/api/generated/model";
import { REDESIGN_OFF, redesignOffer } from "../src/redesign";

/** A deployment answer as today's server sends it, before the new design: no `redesign` at all. */
const today = {
  multiTenant: true,
  sharedConversations: true,
} as unknown as Deployment;

describe("the new design's switch on the phone", () => {
  test("an older server, or nobody signed in, keeps today's app", () => {
    expect(redesignOffer(undefined)).toEqual(REDESIGN_OFF);
    expect(redesignOffer(null)).toEqual(REDESIGN_OFF);
    expect(redesignOffer(today)).toEqual(REDESIGN_OFF);
  });

  test("a server that serves every part but doesn't offer the switch keeps today's app", () => {
    expect(
      redesignOffer({
        ...today,
        redesign: false,
        mainConversations: true,
        personalOrder: true,
        requests: true,
        inbox: true,
      }),
    ).toEqual(REDESIGN_OFF);
  });

  test("only an exact true turns it on", () => {
    expect(
      redesignOffer({ ...today, redesign: "true" } as unknown as Deployment),
    ).toEqual(REDESIGN_OFF);
  });

  test("the switch on shows each part only where the server serves it", () => {
    expect(redesignOffer({ ...today, redesign: true })).toEqual({
      on: true,
      mainConversations: false,
      personalOrder: false,
      requests: false,
      inbox: false,
      listFilters: false,
    });
    expect(
      redesignOffer({
        ...today,
        redesign: true,
        mainConversations: true,
        personalOrder: true,
        requests: true,
        inbox: true,
        listFilters: true,
      }),
    ).toEqual({
      on: true,
      mainConversations: true,
      personalOrder: true,
      requests: true,
      inbox: true,
      listFilters: true,
    });
  });
});
