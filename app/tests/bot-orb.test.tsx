import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's orb, in its own palette: one SVG drawing at every size. It stands still at rest and while
 * it waits, and is live (it breathes, in CSS) only while its Bot works, so a sidebar of twenty
 * idle Bots moves nothing. While something from its Bot waits on the person it wears two arcs, drawn
 * beside it in CSS (bots-panel-waiting-arcs.test.tsx looks at them in a real browser).
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the orb is announced by the Bot's name", () => {
  const view = render(
    <BotOrb finish={null} name="Expense Review" seed="expense-review" />,
  );
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Expense Review",
  );
});

test("a small, idle orb is drawn still", () => {
  const view = render(
    <BotOrb finish={null} name="Knowledge" seed="knowledge" size={24} />,
  );
  expect(view.getByRole("img").dataset.variant).toBe("static");
});

test("an idle orb is still at any size", () => {
  const view = render(
    <BotOrb finish={null} name="Knowledge" seed="knowledge" size={96} />,
  );
  expect(view.getByRole("img").dataset.variant).toBe("static");
});

test("a waiting orb is still: the next move is the person's", () => {
  const view = render(
    <BotOrb
      finish={null}
      name="Knowledge"
      seed="knowledge"
      size={96}
      state="waiting"
    />,
  );
  expect(view.getByRole("img").dataset.variant).toBe("static");
});

test("an orb says its state for its arcs to be drawn by, and names the Bot alone, waiting or not", () => {
  const view = render(
    <>
      <BotOrb
        finish={null}
        name="Knowledge"
        seed="knowledge"
        size={24}
        state="waiting"
      />
      <BotOrb finish={null} name="Research" seed="research" size={24} />
    </>,
  );
  const [waiting, idle] = view.getAllByRole("img");
  expect(waiting?.dataset.state).toBe("waiting");
  expect(waiting?.getAttribute("aria-label")).toBe("Knowledge");
  expect(idle?.dataset.state).toBe("idle");
});

test("an orb hands its size to what its state draws around it, so its arcs scale with the orb", () => {
  const view = render(
    <BotOrb
      finish={null}
      name="Knowledge"
      seed="knowledge"
      size={24}
      state="waiting"
    />,
  );
  expect(view.getByRole("img").style.getPropertyValue("--bot-orb-size")).toBe(
    "24px",
  );
});

test("an orb whose routine spoke last says so for its clock to be drawn by; others say nothing", () => {
  const view = render(
    <>
      <BotOrb
        finish={null}
        name="Digest"
        seed="digest"
        size={20}
        startedBy="routine"
      />
      <BotOrb finish={null} name="Research" seed="research" size={20} />
    </>,
  );
  const [routine, own] = view.getAllByRole("img");
  expect(routine?.dataset.startedBy).toBe("routine");
  expect(routine?.getAttribute("aria-label")).toBe("Digest");
  expect(own?.dataset.startedBy).toBeUndefined();
});

test("a working orb is live at any size", () => {
  const view = render(
    <BotOrb
      finish={null}
      name="Knowledge"
      seed="knowledge"
      size={24}
      state="working"
    />,
  );
  expect(view.getByRole("img").dataset.variant).toBe("live");
});

test("two Bots with different seeds get different colors", () => {
  const colors = (seed: string) => {
    const view = render(
      <BotOrb finish={null} name={seed} seed={seed} size={24} />,
    );
    const orb = view.getByRole("img");
    // The ground's sweep, by its first color.
    const fill = orb.querySelector(".bot-orb-ground")?.getAttribute("fill");
    const id = /^url\(#(.+)\)$/.exec(fill ?? "")?.[1];
    const value = [
      orb.dataset.palette,
      orb.querySelector(`[id="${id}"] stop`)?.getAttribute("stop-color"),
    ];
    view.unmount();
    return value;
  };
  // These two seeds land on different palettes.
  expect(colors("knowledge")).toEqual(["sky", "rgb(49,181,255)"]);
  expect(colors("onboarding-buddy")).toEqual(["teal", "rgb(158,255,254)"]);
});

test("the designers' silk folds are drawn at every size, the sidebar's included", () => {
  // Before, an orb of 40px and under left its folds out and was a blur of nine colors: the
  // sidebar's 24px orbs read as a low-resolution picture beside the designers' orbs.
  const silk = (size: number) => {
    const view = render(
      <BotOrb finish={null} name="Knowledge" seed="knowledge" size={size} />,
    );
    const found = view.getByRole("img").querySelector(".bot-orb-silk");
    view.unmount();
    return found !== null;
  };
  expect([14, 20, 24, 32, 40, 96].map(silk)).toEqual([
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
});

test("a starter's folds sit as the designers drew them, another Bot's turn a little", () => {
  const tilt = (seed: string) => {
    const view = render(
      <BotOrb finish={null} name={seed} seed={seed} size={24} />,
    );
    const turn = view
      .getByRole("img")
      .querySelector(".bot-orb-silk")
      ?.getAttribute("transform");
    view.unmount();
    return turn;
  };
  expect(tilt("personal-assistant")).toBe("rotate(0 50 50)");
  expect(tilt("general-assistant")).toBe("rotate(0 50 50)");
  expect(tilt("knowledge")).toBe("rotate(-6 50 50)");
});

test("each orb draws with its own gradients, never another orb's", () => {
  const view = render(
    <>
      <BotOrb finish={null} name="Knowledge" seed="knowledge" size={96} />
      <BotOrb finish={null} name="Risk" seed="risk-analyst" size={96} />
    </>,
  );
  const ids = [...view.container.querySelectorAll("[id]")].map(
    (node) => node.id,
  );
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
  // Every reference lands on a gradient, clip, mask or filter inside the same orb.
  for (const orb of view.getAllByRole("img")) {
    const own = new Set(
      [...orb.querySelectorAll("[id]")].map((node) => node.id),
    );
    const refs = [...orb.querySelectorAll("*")].flatMap((node) =>
      ["fill", "clip-path", "mask", "filter"].flatMap((name) => {
        const found = /^url\(#(.+)\)$/.exec(node.getAttribute(name) ?? "");
        return found ? [found[1]] : [];
      }),
    );
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.filter((ref) => !own.has(ref))).toEqual([]);
  }
});

test("the orb clips to its box with a pixel's margin, so a fractional place never shaves its edge", () => {
  // A browser snaps an svg's clip to whole device pixels and draws inside it at the exact place: in
  // a zoomed window, rows whose orb sat past half a pixel had the circle's bottom row cut flat.
  const view = render(
    <BotOrb finish={null} name="Knowledge" seed="knowledge" size={24} />,
  );
  const art = view.getByRole("img").querySelector("svg");
  expect(art?.getAttribute("style")).toContain("overflow: clip");
  expect(art?.getAttribute("style")).toContain("overflow-clip-margin: 1px");
});
