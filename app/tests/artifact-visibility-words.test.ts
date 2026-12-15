import { describe, expect, test } from "bun:test";
import {
  AUDIENCE_ORDER,
  audienceChoice,
} from "../src/lib/artifacts/sharing/known";
import { visibilityName } from "../src/lib/artifacts/words";

/*
 * FOUND IN THE END-TO-END RUN. The viewer's title line called a private artifact "Only people added"
 * while the Share dialog, one click away, called the same setting "Only people with access". One
 * setting has one name wherever a person reads it.
 */
describe("an artifact's audience", () => {
  test("is called the same in the viewer and in the Share dialog", () => {
    const sharing = {
      policy: { publicLinks: "allowed", outsideInvites: "allowed" },
    };
    for (const visibility of AUDIENCE_ORDER)
      expect(visibilityName(visibility)).toBe(
        audienceChoice(visibility, sharing as never, undefined).label,
      );
  });
});
