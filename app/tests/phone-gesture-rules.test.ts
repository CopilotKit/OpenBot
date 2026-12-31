import { describe, expect, test } from "bun:test";
import { type ViewportFacts, viewportState } from "@/lib/phone/phone-viewport";
import { readingStep } from "@/lib/phone/reading-header";
import {
  pullCloses,
  pullLimit,
  pullShade,
  pullSpringSpeed,
  pullStart,
  pullStrays,
} from "@/lib/phone/sheet-pull";

/*
 * The new design's phone rules, held to the design's own numbers (the prototype's phoneGestures,
 * reading and trackViewport): pulling a sheet down, the header stepping aside while reading, and the
 * keyboard states. Real phones' sizes: an iPhone upright (390x844) and on its side (844x390).
 */

describe("pulling a sheet down", () => {
  test("closes at 29% of the sheet's height, never under 60px or over 122px", () => {
    expect(pullLimit(150)).toBe(60);
    expect(pullLimit(300)).toBeCloseTo(87);
    expect(pullLimit(700)).toBe(122);
  });

  test("a pull starts after 7px down that is mostly down", () => {
    expect(pullStart(6, 0, false)).toBe("wait");
    expect(pullStart(7, 0, false)).toBe("pull");
    expect(pullStart(10, 7.5, false)).toBe("wait");
    expect(pullStart(8, 9, false)).toBe("cancel");
    expect(pullStart(-8, 0, false)).toBe("cancel");
    // A sheet caught springing back can be pushed back up.
    expect(pullStart(-8, 0, true)).toBe("pull");
  });

  test("going far across mid-pull ends it", () => {
    expect(pullStrays(40, 72)).toBe(false);
    expect(pullStrays(40, 73)).toBe(true);
    expect(pullStrays(100, 90)).toBe(false);
  });

  test("let go past the limit, or fast past 36px, it closes; moving back up, it never does", () => {
    const limit = pullLimit(400);
    expect(pullCloses(limit, limit, 0)).toBe(true);
    expect(pullCloses(limit - 1, limit, 0)).toBe(false);
    expect(pullCloses(37, limit, 641)).toBe(true);
    expect(pullCloses(36, limit, 2000)).toBe(false);
    expect(pullCloses(37, limit, 640)).toBe(false);
    expect(pullCloses(limit + 20, limit, -481)).toBe(false);
  });

  test("the backdrop fades to 55% at the limit, never under 10%", () => {
    expect(pullShade(0, 100)).toBe(1);
    expect(pullShade(100, 100)).toBeCloseTo(0.55);
    expect(pullShade(1000, 100)).toBe(0.1);
  });

  test("the spring back starts no faster than the design allows", () => {
    expect(pullSpringSpeed(-2000)).toBe(-900);
    expect(pullSpringSpeed(1000)).toBe(320);
  });
});

describe("the header while reading", () => {
  const at = (top: number, travel: number, direction: number) =>
    readingStep({
      top,
      scrollHeight: 4000,
      clientHeight: 790,
      travel,
      direction,
      headerFocused: false,
    });

  test("steps aside after 12px down, comes back after 12px up", () => {
    expect(at(600, 11, 1)).toBeNull();
    expect(at(600, 12, 1)).toBe(true);
    expect(at(600, 12, -1)).toBe(false);
  });

  test("shows near the top and the end", () => {
    expect(at(47, 40, 1)).toBe(false);
    expect(at(4000 - 790 - 14, 40, 1)).toBe(false);
  });

  test("never steps aside while one of its buttons has the focus", () => {
    expect(
      readingStep({
        top: 600,
        scrollHeight: 4000,
        clientHeight: 790,
        travel: 40,
        direction: 1,
        headerFocused: true,
      }),
    ).toBe(false);
  });
});

describe("the phone's keyboard states", () => {
  const upright: ViewportFacts = {
    phone: true,
    scale: 1,
    visibleHeight: 844,
    innerWidth: 390,
    innerHeight: 844,
    keyboardOpen: false,
    composerFocused: false,
    fieldFocused: false,
    composing: false,
    hidden: false,
    coarse: true,
  };
  const sideways: ViewportFacts = {
    ...upright,
    visibleHeight: 390,
    innerWidth: 844,
    innerHeight: 390,
  };

  test("at rest, nothing is set", () => {
    expect(viewportState(upright)).toEqual({
      typing: false,
      short: false,
      oneLine: false,
      tooSmall: false,
    });
  });

  test("the keyboard up (as visible-screen measures it) is typing", () => {
    const state = viewportState({
      ...upright,
      keyboardOpen: true,
      composerFocused: true,
      fieldFocused: true,
      visibleHeight: 470,
    });
    expect(state.typing).toBe(true);
    expect(state.short).toBe(false);
  });

  test("Safari 27.3 shrinks the page itself: a short page with a field focused is typing", () => {
    expect(
      viewportState({
        ...upright,
        innerHeight: 470,
        visibleHeight: 470,
        fieldFocused: true,
      }).typing,
    ).toBe(true);
  });

  test("under 360px tall the window is short; the message box goes to one line under 115px", () => {
    expect(viewportState(sideways).short).toBe(false);
    expect(
      viewportState({ ...sideways, innerHeight: 359, visibleHeight: 359 })
        .short,
    ).toBe(true);
    const typing = viewportState({
      ...sideways,
      keyboardOpen: true,
      composerFocused: true,
      fieldFocused: true,
      visibleHeight: 110,
    });
    expect(typing).toMatchObject({ typing: true, short: true, oneLine: true });
  });

  test("under 24px left on its side, the box is too small, unless an IME is composing or zoomed", () => {
    const squeezed = {
      ...sideways,
      keyboardOpen: true,
      composerFocused: true,
      fieldFocused: true,
      visibleHeight: 4,
    };
    expect(viewportState(squeezed).tooSmall).toBe(true);
    expect(viewportState({ ...squeezed, composing: true }).tooSmall).toBe(
      false,
    );
    expect(viewportState({ ...squeezed, scale: 1.5 }).tooSmall).toBe(false);
    expect(viewportState({ ...squeezed, coarse: false }).tooSmall).toBe(false);
  });

  test("off a phone, nothing is set", () => {
    expect(
      viewportState({
        ...upright,
        phone: false,
        innerWidth: 1280,
        innerHeight: 400,
        fieldFocused: true,
      }),
    ).toEqual({ typing: false, short: false, oneLine: false, tooSmall: false });
  });
});
