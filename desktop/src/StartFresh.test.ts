import { expect, test } from "bun:test";
import { heldIn } from "./StartFresh";

/*
 * Start fresh deletes the artifacts store's volume with the rest of a previous installation's
 * data, and says so in the person's words: the names below are the ones native setup verifies on
 * a real engine, by Compose project.
 */
test("names a previous installation's artifacts among what Start fresh deletes", () => {
  expect(
    heldIn([
      "openbot-desktop_agent-profiles",
      "openbot-desktop_agent-workspace",
      "openbot-desktop_artifacts-data",
      "openbot-desktop_postgres-data",
    ]),
  ).toEqual([
    "Saved chats, Bots and settings",
    "Artifacts and their versions",
    "Bot files",
    "Browser sign-ins",
  ]);
  expect(heldIn(["openbot_artifacts-data"])).toEqual([
    "Artifacts and their versions",
  ]);
});
