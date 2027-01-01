import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { FINISHES, type FinishName } from "@openbot/tokens/finishes";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { useRef, useState } from "react";
import {
  FinishPicker,
  FinishPickerTrigger,
  firstFreeFinish,
} from "@/components/bots/finish-picker";
import { botFinish } from "@/lib/finish";
import { settleReactWork } from "./settle-react-work";

/**
 * The new design's finish picker, as New Bot and Bot settings use it: the orb opens a palette of
 * every finish, each named; one tab stop, arrows move, a press chooses, Escape closes and gives focus
 * back to the orb. And the finish a new Bot starts in.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.test/" });
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

/** Queries on the page, read once the page exists (after the registrator). */
const screen = () => within(document.body);

/** A host as Bot settings has one: the orb, and the palette under it while open. */
function Host({ saved, seed }: { saved: string | null; seed: string }) {
  const [finish, setFinish] = useState<string | null>(saved);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <FinishPickerTrigger
        controls="palette"
        expanded={open}
        finish={finish}
        name="Scout"
        onToggle={() => setOpen((was) => !was)}
        ref={trigger}
        seed={seed}
        size={36}
      />
      {open ? (
        <FinishPicker
          id="palette"
          onChoose={setFinish}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
          value={botFinish(seed, finish).finish.name}
        />
      ) : null}
    </div>
  );
}

const swatches = () =>
  screen()
    .getByRole("group", { name: "Orb color" })
    .querySelectorAll<HTMLButtonElement>("button");

test("the orb opens every finish, named, with the chosen one pressed and the only tab stop", () => {
  render(<Host saved="gold" seed="agent_1" />);
  const orb = screen().getByRole("button", { name: "Choose orb color, Gold" });
  expect(orb.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(orb);
  expect(orb.getAttribute("aria-expanded")).toBe("true");
  const all = [...swatches()];
  expect(all.map((b) => b.getAttribute("aria-label"))).toEqual(
    FINISHES.map((f) => f.label),
  );
  expect(all).toHaveLength(16);
  const pressed = all.filter((b) => b.getAttribute("aria-pressed") === "true");
  expect(pressed.map((b) => b.getAttribute("aria-label"))).toEqual(["Gold"]);
  expect(all.filter((b) => b.tabIndex === 0)).toEqual(pressed);
  expect(document.activeElement).toBe(pressed[0] as HTMLButtonElement);
});

test("arrows move focus without choosing, a press chooses, Escape gives focus back to the orb", () => {
  render(<Host saved={null} seed="agent_2" />);
  fireEvent.click(screen().getByRole("button", { name: /^Choose orb color/ }));
  const before = document.activeElement as HTMLButtonElement;
  const chosen = before.getAttribute("aria-label");
  fireEvent.keyDown(before, { key: "ArrowRight" });
  const next = document.activeElement as HTMLButtonElement;
  expect(next).not.toBe(before);
  expect(next.getAttribute("aria-pressed")).toBe("false");
  fireEvent.keyDown(next, { key: "End" });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Onyx");
  fireEvent.keyDown(document.activeElement as Element, { key: "Home" });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Ruby");
  // Nothing chosen by moving.
  expect(
    screen().getByRole("button", { name: `Choose orb color, ${chosen}` }),
  ).toBeTruthy();

  fireEvent.click(screen().getByRole("button", { name: "Lagoon" }));
  expect(
    screen()
      .getByRole("button", { name: "Lagoon" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.keyDown(screen().getByRole("button", { name: "Lagoon" }), {
    key: "Escape",
  });
  const orb = screen().getByRole("button", {
    name: "Choose orb color, Lagoon",
  });
  expect(orb.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(orb);
  expect(screen().queryByRole("group", { name: "Orb color" })).toBeNull();
});

test("a saved name this app doesn't know is drawn from the seed and not offered as chosen", () => {
  render(<Host saved="aurora" seed="agent_3" />);
  const fromSeed = botFinish("agent_3", null).finish;
  fireEvent.click(
    screen().getByRole("button", {
      name: `Choose orb color, ${fromSeed.label}`,
    }),
  );
  const pressed = [...swatches()].filter(
    (b) => b.getAttribute("aria-pressed") === "true",
  );
  expect(pressed.map((b) => b.getAttribute("aria-label"))).toEqual([
    fromSeed.label,
  ]);
});

test("a new Bot starts in the first colour none of the person's Bots has, never Marble or a metal", () => {
  const colours: FinishName[] = [
    "ruby",
    "red",
    "orange",
    "yellow",
    "citron",
    "mint",
    "teal",
    "sky",
    "cobalt",
    "lilac",
    "pink",
  ];
  expect(firstFreeFinish([])).toBe("ruby");
  expect(
    firstFreeFinish([
      { avatarSeed: "a", finish: "ruby" },
      { avatarSeed: "b", finish: "red" },
      { avatarSeed: "c", finish: "gold" },
    ]),
  ).toBe("orange");
  // Every colour taken: the colours in turn, by how many Bots there are.
  const every = colours.map((finish, i) => ({ avatarSeed: `s${i}`, finish }));
  expect(firstFreeFinish(every)).toBe(colours[every.length % 11]);
  expect(
    firstFreeFinish([...every, { avatarSeed: "x", finish: "white" }]),
  ).toBe(colours[12 % 11]);
});
