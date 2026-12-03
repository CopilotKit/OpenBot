import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Slider } from "@/components/ui/slider";
import { settleReactWork } from "./settle-react-work";

/*
 * The Slider primitive: shadcn's, on Base UI. It is a slider to the keyboard and a screen reader,
 * steps by its `step`, stays inside `min` and `max`, and says when a change is settled
 * (`onValueCommitted`), so a caller can save on that and not on every step of a drag.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * The slider's `input`, named "Size". Base UI hides a thumb until it has measured the track, and
 * happy-dom lays nothing out, so the role queries skip it here: it is read from the DOM, and its name
 * is checked as a screen reader would get it.
 */
function sliderIn(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    'input[type="range"]',
  );
  if (!input) throw new Error("no slider input");
  expect(input.getAttribute("aria-label")).toBe("Size");
  return input;
}

function Stops({
  committed,
  disabled,
}: {
  committed: number[];
  disabled?: boolean;
}) {
  const [value, setValue] = useState(1);
  return (
    <Slider
      aria-label="Size"
      disabled={disabled}
      getAriaValueText={(_, stop) =>
        ["Small", "Medium", "Large", "Extra large"][stop] ?? ""
      }
      max={3}
      min={0}
      onValueChange={(next) => setValue(next as number)}
      onValueCommitted={(next) => committed.push(next as number)}
      step={1}
      value={value}
    />
  );
}

test("the arrows move it a step at a time, inside its bounds, and each step is committed", async () => {
  const committed: number[] = [];
  const { container } = render(<Stops committed={committed} />);
  const slider = sliderIn(container);
  expect(slider.getAttribute("aria-valuenow")).toBe("1");
  // Said in words, where a number means nothing alone.
  expect(slider.getAttribute("aria-valuetext")).toBe("Medium");

  const user = userEvent.setup({ document });
  slider.focus();
  await user.keyboard("{ArrowRight}");
  expect(slider.getAttribute("aria-valuenow")).toBe("2");
  await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
  expect(slider.getAttribute("aria-valuenow")).toBe("3");
  await user.keyboard("{Home}");
  expect(slider.getAttribute("aria-valuenow")).toBe("0");

  expect(committed).toContain(2);
  expect(committed.at(-1)).toBe(0);
});

test("a disabled slider doesn't move", async () => {
  const committed: number[] = [];
  const { container } = render(<Stops committed={committed} disabled />);
  const slider = sliderIn(container);
  slider.focus();
  await userEvent.setup({ document }).keyboard("{ArrowRight}");
  expect(slider.getAttribute("aria-valuenow")).toBe("1");
  expect(committed).toEqual([]);
});

test("each part carries its data-slot, as every primitive does", () => {
  const { container } = render(<Stops committed={[]} />);
  for (const slot of [
    "slider",
    "slider-control",
    "slider-track",
    "slider-range",
    "slider-thumb",
  ])
    expect(container.querySelector(`[data-slot="${slot}"]`)).not.toBeNull();
});

test("the default look measures as shadcn's base-nova Slider: a h-1 track and a size-3 thumb", () => {
  // A stock shadcn component keeps its sizes here; only its corner and shadow steps may change
  // (docs/design-system.md). Drawn at h-1.5 and size-4, the new-york sizes, it measured otherwise.
  const { container } = render(<Stops committed={[]} />);
  const track = container.querySelector('[data-slot="slider-track"]');
  const thumb = container.querySelector('[data-slot="slider-thumb"]');
  expect(track?.className).toContain("data-[orientation=horizontal]:h-1 ");
  expect(track?.className).not.toContain("h-1.5");
  expect(thumb?.className.split(" ")).toContain("size-3");
  expect(thumb?.className.split(" ")).not.toContain("size-4");
});

test("steps marks each stop with a dot and draws no filled range", () => {
  const { container } = render(
    <Slider
      aria-label="Size"
      max={3}
      min={0}
      step={1}
      value={1}
      variant="steps"
    />,
  );
  expect(container.querySelectorAll('[data-slot="slider-stop"]').length).toBe(
    4,
  );
  expect(container.querySelector('[data-slot="slider-range"]')).toBeNull();
  expect(
    container
      .querySelector('[data-slot="slider"]')
      ?.getAttribute("data-variant"),
  ).toBe("steps");
});

test("a range too fine to mark draws no dots", () => {
  const { container } = render(
    <Slider aria-label="Volume" max={100} min={0} value={40} variant="steps" />,
  );
  expect(container.querySelectorAll('[data-slot="slider-stop"]').length).toBe(
    0,
  );
});
