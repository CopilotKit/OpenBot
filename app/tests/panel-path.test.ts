import { expect, test } from "bun:test";
import {
  type PanelFrame,
  type PanelNow,
  PanelPath,
  type PanelPlace,
} from "@/lib/sidebar-layout/panel-path";

/*
 * The side panel's own Back. A person opens panels from many places; Back goes the way they came,
 * not the browser's way, and opening a panel already on that way unwinds to it instead of looping.
 */

/** A tiny panel host: what is shown, and opening one the way the app does (capture, then visit). */
function host(fresh?: (name: string, source: PanelFrame) => boolean) {
  const path = new PanelPath(fresh);
  let shown: PanelNow | null = null;
  const open = (place: PanelPlace, label: string, from?: PanelFrame | null) => {
    const source = from === undefined ? path.capture(shown) : from;
    const returning = path.visit(place, source);
    shown = {
      ...place,
      label,
      top: returning?.top ?? 0,
      focus: returning?.focus ?? null,
    };
    return returning;
  };
  return {
    path,
    open,
    scroll(top: number, focus: string | null = null) {
      if (shown) shown = { ...shown, top, focus };
    },
    shown: () => shown,
    back() {
      const frame = path.back;
      if (!frame) return null;
      return open(frame, frame.label, frame);
    },
    close() {
      path.clear();
      shown = null;
    },
  };
}

const at = (name: string, extra: Partial<PanelPlace> = {}): PanelPlace => ({
  name,
  chat: "c1",
  bot: "b1",
  ...extra,
});

test("Back goes the way the person came, and restores where they were", () => {
  const panel = host();
  panel.open(at("bot-settings"), "Bot settings");
  expect(panel.path.back).toBeNull();
  expect(panel.path.backLabel()).toBe("Back");

  panel.scroll(240, "connectors");
  panel.open(at("connectors"), "Connectors");
  expect(panel.path.backLabel()).toBe("Back to Bot settings");

  const returned = panel.back();
  expect(returned?.name).toBe("bot-settings");
  expect(panel.shown()).toMatchObject({
    name: "bot-settings",
    top: 240,
    focus: "connectors",
  });
  expect(panel.path.back).toBeNull();
});

test("opening a panel already on the way back unwinds to it, never making it its own parent", () => {
  const panel = host();
  panel.open(at("profile"), "Profile");
  panel.open(at("skills"), "Skills");
  panel.open(at("skill", { view: { screen: "skill", arg: "s1" } }), "A skill");
  // Save on the skill returns to Skills: the skill's parent, not a new child of the skill.
  panel.open(at("skills"), "Skills");
  expect(panel.path.backLabel()).toBe("Back to Profile");
  expect(panel.path.includes("skill")).toBe(false);
  panel.back();
  expect(panel.shown()?.name).toBe("profile");
  expect(panel.path.back).toBeNull();
});

test("a different view of the same panel is a new step, the same view unwinds", () => {
  const panel = host();
  panel.open(at("detail", { view: { screen: "a", arg: 1 } }), "A");
  panel.open(at("detail", { view: { screen: "a", arg: 2 } }), "A 2");
  expect(panel.path.backLabel()).toBe("Back to A");
  panel.open(at("detail", { view: { screen: "a", arg: 1 } }), "A");
  expect(panel.path.back).toBeNull();
});

test("the same panel in another conversation or Bot is a new step", () => {
  const panel = host();
  panel.open(at("files"), "Files");
  panel.open(at("files", { chat: "c2" }), "Files");
  expect(panel.path.backLabel()).toBe("Back to Files");
  panel.open(at("files", { bot: "b2", chat: "c3" }), "Files");
  expect(panel.path.includes("files")).toBe(true);
});

test("a launcher that always opens anew drops the older one, keeping the panel just left", () => {
  const panel = host((name) => name === "workspace");
  panel.open(at("workspace"), "Workspace");
  panel.open(at("profile"), "Profile");
  panel.open(at("workspace"), "Workspace");
  expect(panel.path.backLabel()).toBe("Back to Profile");
  panel.back();
  expect(panel.shown()?.name).toBe("profile");
  // The older Workspace is gone from the way back.
  expect(panel.path.back).toBeNull();
});

test("closing the panel forgets the way back", () => {
  const panel = host();
  panel.open(at("a"), "A");
  panel.open(at("b"), "B");
  panel.close();
  panel.open(at("c"), "C");
  expect(panel.path.back).toBeNull();
});
