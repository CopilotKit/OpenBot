import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { EXAMPLE_SHEET } from "@openbot/shared/artifacts/examples";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { SheetView } from "@/components/artifacts/kinds/sheet";
import { settleReactWork } from "./settle-react-work";

/**
 * A sheet's cells are reachable from the keyboard: one cell is in the Tab order, and the arrow keys
 * move the chosen cell, and focus with it, so the formula bar can be read without a mouse.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function cells(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("td[data-cell]")];
}

test("only the first cell is in the Tab order until one is chosen", () => {
  const { container } = render(
    <SheetView content={EXAMPLE_SHEET} mode="view" />,
  );
  const inTabOrder = cells(container).filter((cell) => cell.tabIndex === 0);
  expect(inTabOrder.map((cell) => cell.dataset.cell)).toEqual(["0:0"]);
});

test("the arrow keys move the chosen cell and its focus", () => {
  const { container } = render(
    <SheetView content={EXAMPLE_SHEET} mode="view" />,
  );
  const first = container.querySelector<HTMLElement>('td[data-cell="0:0"]');
  if (!first) throw new Error("no first cell");
  first.focus();

  fireEvent.keyDown(first, { key: "ArrowRight" });
  const right = container.querySelector<HTMLElement>('td[data-cell="0:1"]');
  expect(document.activeElement).toBe(right);
  expect(right?.dataset.selected).toBe("true");
  expect(right?.tabIndex).toBe(0);
  expect(first.tabIndex).toBe(-1);

  if (!right) throw new Error("no second cell");
  fireEvent.keyDown(right, { key: "ArrowDown" });
  const below = container.querySelector<HTMLElement>('td[data-cell="1:1"]');
  expect(document.activeElement).toBe(below);
  expect(below?.dataset.selected).toBe("true");
});

test("the arrow keys stop at the sheet's edge", () => {
  const { container } = render(
    <SheetView content={EXAMPLE_SHEET} mode="view" />,
  );
  const first = container.querySelector<HTMLElement>('td[data-cell="0:0"]');
  if (!first) throw new Error("no first cell");
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowUp" });
  fireEvent.keyDown(first, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(first);
  expect(first.dataset.selected).toBe("true");
});
