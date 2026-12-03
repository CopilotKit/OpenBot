import { expect, test } from "bun:test";
import {
  DEFAULT_APP,
  DEFAULT_WINDOW,
  decodeState,
  encodeState,
  isFake,
  splitFake,
  type WorkbenchState,
} from "./urlState";
const views = [{ id: "app-home" }, { id: "setup" }];
test("a shared view preserves route, viewport, role and fake boundary overrides", () => {
  const state: WorkbenchState = {
    scene: "app-home",
    route: "/connections?search=mail#tools",
    window: { ...DEFAULT_WINDOW, width: 1200, theme: "light" },
    app: { ...DEFAULT_APP, host: "browser", role: "owner" },
    env: {},
    answers: { update_offer: { mode: "never" } },
    api: { "GET /api/v2/me": { mode: "fail", status: 503 } },
  };
  expect(decodeState(encodeState(state), views, ["update_offer"])).toEqual({
    state,
    notices: [],
  });
  expect(encodeState(state)).not.toContain("at=");
});
test("defaults to Home and refuses an external route", () => {
  expect(decodeState("", views, []).state.scene).toBe("app-home");
  expect(
    decodeState("route=//example.com", views, []).state.route,
  ).toBeUndefined();
});
test("a link names a setup view's fake state, and refuses one that is not a hash or a search", () => {
  const state: WorkbenchState = {
    scene: "setup",
    fake: "?stopped#status",
    window: DEFAULT_WINDOW,
    app: DEFAULT_APP,
    env: {},
    answers: {},
    api: {},
  };
  expect(decodeState(encodeState(state), views, [])).toEqual({
    state,
    notices: [],
  });
  const bad = decodeState("scene=setup&fake=update short", views, []);
  expect(bad.state.fake).toBeUndefined();
  expect(bad.notices).toEqual([
    'The fake state "update short" is not valid. Write a hash, a search or both, for example #update-short or ?stopped#status. The workbench uses the view\'s own.',
  ]);
});
test("a fake state splits into the frame's search and hash", () => {
  expect(splitFake("#update-short")).toEqual({
    search: "",
    hash: "#update-short",
  });
  expect(splitFake("?stopped#status")).toEqual({
    search: "?stopped",
    hash: "#status",
  });
  expect(splitFake("?offer")).toEqual({ search: "?offer", hash: "" });
  for (const text of ["#", "?", "", "update", "#a b"])
    expect(isFake(text)).toBe(false);
});
