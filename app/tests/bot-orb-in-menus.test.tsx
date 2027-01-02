import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";

/**
 * A Bot's orb in a menu or a picker is drawn at its own size, not shrunk to 16px.
 *
 * Seen in a new conversation's To: list (end-to-end screenshots, 15 Dec 2026): a Bot's orb was
 * smaller than the New Bot orb above it and sat at the top of its box, above the line of the name
 * beside it. The app's menu rows (combobox, dropdown, select, context menu and the rest) shrink
 * every svg in them that has no size class to 16px, and the orb's drawing is an svg sized only by
 * its 100%. Every such rule in the primitives is read from the source here, so a new one is held
 * to the same.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

setDefaultTimeout(15_000);

const UI = join(import.meta.dir, "..", "src", "components", "ui");

/** Each svg selector a menu row's class shrinks, as Tailwind writes it: `[&_svg:not(...)]`. */
function shrinkingSelectors(): string[] {
  const found = new Set<string>();
  for (const file of readdirSync(UI).filter((name) => name.endsWith(".tsx"))) {
    const source = readFileSync(join(UI, file), "utf8");
    for (const match of source.matchAll(/\[&_(svg:not\(\[[^\]]+\]\))\]:size-/g))
      if (match[1]) found.add(match[1].replaceAll("'", '"'));
  }
  return [...found];
}

test("no menu row's svg rule catches a Bot's orb", () => {
  const selectors = shrinkingSelectors();
  expect(selectors.length).toBeGreaterThan(0);
  const view = render(
    <BotOrb finish={null} name="Tally" seed="tally" size={24} />,
  );
  for (const selector of selectors)
    expect(view.container.querySelector(selector)).toBeNull();
});
