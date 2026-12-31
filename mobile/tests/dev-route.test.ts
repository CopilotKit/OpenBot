import { expect, test } from "bun:test";
import { devRouteFrom } from "../src/dev-route";

/*
 * A development build launched with `-openbotDevRoute <path>` opens that screen (src/dev-launch-route.ts), so the
 * simulator checks never open a link, which makes iOS ask "Open in OpenBot?". Only a path in the app is taken.
 */
test("a path in the app is opened, as given", () => {
  expect(devRouteFrom("/gallery?only=Inbox&theme=dark")).toBe(
    "/gallery?only=Inbox&theme=dark",
  );
  expect(devRouteFrom("  /gallery  ")).toBe("/gallery");
});

test("anything else opens nothing", () => {
  for (const value of [
    undefined,
    null,
    42,
    "",
    "gallery",
    "//evil.example/x",
    "https://evil.example",
    "openbotmobile://gallery",
    "/gallery?only=Bot orbs",
  ])
    expect(devRouteFrom(value)).toBeNull();
});
