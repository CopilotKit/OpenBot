import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's orb, in its own palette: one SVG drawing at every size. It stands still at rest and while
 * it waits, and is live (it breathes and its folds drift, in CSS) only while its Bot works, so a
 * sidebar of twenty idle Bots moves nothing.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the orb is announced by the Bot's name", () => {
  const view = render(<BotOrb name="Expense Review" seed="expense-review" />);
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Expense Review",
  );
});

test("a small, idle orb is drawn still", () => {
  const view = render(<BotOrb name="Knowledge" seed="knowledge" size={24} />);
  expect(view.getByRole("img").dataset.variant).toBe("static");
});

test("an idle orb is still at any size", () => {
  const view = render(<BotOrb name="Knowledge" seed="knowledge" size={96} />);
  expect(view.getByRole("img").dataset.variant).toBe("static");
});

test("a waiting orb is still: the next move is the person's", () => {
  const view = render(
    <BotOrb name="Knowledge" seed="knowledge" size={96} state="waiting" />,
  );
  expect(view.getByRole("img").dataset.variant).toBe("static");
});

test("a working orb is live at any size", () => {
  const view = render(
    <BotOrb name="Knowledge" seed="knowledge" size={24} state="working" />,
  );
  expect(view.getByRole("img").dataset.variant).toBe("live");
});

test("two Bots with different seeds get different colors", () => {
  const colors = (seed: string) => {
    const view = render(<BotOrb name={seed} seed={seed} size={24} />);
    const orb = view.getByRole("img");
    const value = [
      orb.dataset.palette,
      orb.querySelector(".bot-orb-ground")?.getAttribute("fill"),
    ];
    view.unmount();
    return value;
  };
  // These two seeds land on different palettes.
  expect(colors("knowledge")).toEqual(["sky", "rgb(105,205,254)"]);
  expect(colors("risk-analyst")).toEqual(["violet", "rgb(136,138,253)"]);
});

test("the folds are drawn only where there is room for them, over 40px", () => {
  const folds = (size: number) => {
    const view = render(
      <BotOrb name="Knowledge" seed="knowledge" size={size} />,
    );
    const found = view.getByRole("img").querySelector(".bot-orb-folds");
    view.unmount();
    return found !== null;
  };
  expect([24, 32, 40, 41, 66, 96].map(folds)).toEqual([
    false,
    false,
    false,
    true,
    true,
    true,
  ]);
});

test("a starter's folds sit as the designers drew them, another Bot's turn a little", () => {
  const tilt = (seed: string) => {
    const view = render(<BotOrb name={seed} seed={seed} size={96} />);
    const turn = view
      .getByRole("img")
      .querySelector(".bot-orb-folds")
      ?.parentElement?.getAttribute("transform");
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
      <BotOrb name="Knowledge" seed="knowledge" size={96} />
      <BotOrb name="Risk" seed="risk-analyst" size={96} />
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
