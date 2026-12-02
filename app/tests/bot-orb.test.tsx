import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's mark: one shape in one chart color, both picked by its seed, drawn the same at every size.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the mark is announced by the Bot's name", () => {
  const view = render(<BotOrb name="Expense Review" seed="expense-review" />);
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Expense Review",
  );
});

test("the mark is the same at every size", () => {
  const mark = (size: number) => {
    const view = render(
      <BotOrb name="Knowledge" seed="knowledge" size={size} />,
    );
    const { shape, color, variant } = view.getByRole("img").dataset;
    view.unmount();
    return { shape, color, variant };
  };
  expect(mark(16)).toEqual(mark(96));
  expect(mark(16).variant).toBe("mark");
});

test("the mark takes its color from the scheme's chart tokens", () => {
  const view = render(<BotOrb name="Knowledge" seed="knowledge" size={24} />);
  const mark = view.getByRole("img");
  expect(mark.className).toContain(`bg-chart-${mark.dataset.color}`);
  expect(mark.getAttribute("style") ?? "").toContain("clip-path");
});

test("a working mark pulses, and holds still when less motion is asked for", () => {
  const view = render(
    <BotOrb name="Knowledge" seed="knowledge" size={24} state="working" />,
  );
  const mark = view.getByRole("img");
  expect(mark.className).toContain("animate-pulse");
  expect(mark.className).toContain("motion-reduce:animate-none");
});

test("two Bots with different seeds get different marks", () => {
  const mark = (seed: string) => {
    const view = render(<BotOrb name={seed} seed={seed} size={24} />);
    const { shape, color } = view.getByRole("img").dataset;
    view.unmount();
    return `${shape} ${color}`;
  };
  expect(mark("knowledge")).not.toBe(mark("risk-analyst"));
});
