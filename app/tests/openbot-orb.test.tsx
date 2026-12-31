import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";

/*
 * OpenBot's own mark is the designers' orb, in OpenBot's colors, wherever it is drawn (dogfooding,
 * Sam, Dec 28: the sidebar's orb and Desktop's were an older one than the app icon's). What it
 * shows of a state is on the whole orb (`data-state`), never inside its drawing.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("draws OpenBot's orb in the designers' layers at the size it is given", () => {
  const view = render(<OpenBotOrb size="28px" />);
  const orb = view.container.querySelector<HTMLElement>("[data-orb=openbot]");
  expect(orb).not.toBeNull();
  expect(orb?.getAttribute("aria-hidden")).toBe("true");
  expect(orb?.dataset.state).toBe("idle");
  expect(orb?.style.width).toBe("28px");
  expect(orb?.style.height).toBe("28px");
  // The designers' drawing: clipped to its circle, with their silk folds over the ground.
  expect(orb?.querySelector("svg clipPath circle")).not.toBeNull();
  expect(orb?.querySelector("image.bot-orb-silk")).not.toBeNull();
});

test("carries its state on the whole orb, and holds still when asked", () => {
  const view = render(
    <>
      <OpenBotOrb size={40} state="thinking" />
      <OpenBotOrb size="100%" state="listening" still />
    </>,
  );
  const [thinking, listening] =
    view.container.querySelectorAll<HTMLElement>("[data-orb=openbot]");
  expect(thinking?.dataset.state).toBe("thinking");
  expect(thinking?.style.width).toBe("40px");
  expect(listening?.dataset.state).toBe("listening");
  expect(listening?.hasAttribute("data-still")).toBe(true);
  expect(listening?.style.width).toBe("100%");
});
