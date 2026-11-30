import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { IconClock } from "@tabler/icons-react";
import { cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";
import { RoutineTile } from "@/components/routines/routine-tile";
import { ORB_NAMES, TILE_FIELDS, TILE_INK } from "@/lib/orb-look";
import { settleReactWork } from "./settle-react-work";

/*
 * A routine's tile: its glyph on a field in its Bot's colors (the designers' "Gradients/*"), picked
 * by the Bot's seed as the Bot's orb is.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("a routine's tile is in its Bot's colors, the palette its orb is in", () => {
  for (const seed of ["personal-assistant", "knowledge", "risk-analyst"]) {
    const view = render(
      <>
        <RoutineTile seed={seed}>
          <IconClock />
        </RoutineTile>
        <BotOrb name={seed} seed={seed} />
      </>,
    );
    const tile = view.container.querySelector<HTMLElement>(
      "[data-slot=routine-tile]",
    );
    expect(tile?.dataset.palette).toBe(
      view.getByRole("img").dataset.palette as string,
    );
    expect(tile?.style.backgroundImage).toContain("radial-gradient(");
    view.unmount();
  }
});

test("a tile is decorative: the row it leads names the routine", () => {
  const view = render(
    <RoutineTile seed="knowledge">
      <IconClock />
    </RoutineTile>,
  );
  expect(
    view.container
      .querySelector("[data-slot=routine-tile]")
      ?.getAttribute("aria-hidden"),
  ).toBe("true");
});

/*
 * The glyph can be seen on every Bot's field: 3:1 at least (WCAG 1.4.11, a graphic that carries
 * meaning) everywhere under it, the 16px glyph in the middle of the 32px tile. The fields are drawn
 * as the browser draws a CSS radial gradient (stops mixed in sRGB with their alpha premultiplied,
 * layers laid over one another), so this is the color a person sees, light theme or dark: the field
 * and the glyph are the Bot's, the same in both.
 */

type Stop = readonly number[];

/** A gradient's color `t` of the way out (0 at its centre, 1 at its radius), straight RGBA. */
function gradientAt(stops: readonly Stop[], t: number): number[] {
  const at = t * 100;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (at <= first[4]) return first.slice(0, 4);
  if (at >= last[4]) return last.slice(0, 4);
  const after = stops.findIndex((stop) => stop[4] >= at);
  const [a, b] = [stops[after - 1], stops[after]];
  const k = (at - a[4]) / (b[4] - a[4]);
  const alpha = a[3] + (b[3] - a[3]) * k;
  const channel = (i: number) =>
    (a[i] * a[3] + (b[i] * b[3] - a[i] * a[3]) * k) / alpha;
  return alpha === 0
    ? [0, 0, 0, 0]
    : [channel(0), channel(1), channel(2), alpha];
}

/** The field's color at a point, in % of the tile: its layers laid bottom first. */
function fieldAt(name: (typeof ORB_NAMES)[number], x: number, y: number) {
  let color = [0, 0, 0];
  for (const layer of TILE_FIELDS[name]) {
    const t = Math.hypot(x - layer.at[0], y - layer.at[1]) / layer.radius;
    const [r, g, b, alpha] = gradientAt(layer.stops, t);
    color = [r, g, b].map((c, i) => c * alpha + color[i] * (1 - alpha));
  }
  return color;
}

const luminance = (color: number[]) => {
  const [r, g, b] = color.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test("the glyph stands out 3:1 from every Bot's field", () => {
  const [, r, g, b, alpha] =
    /rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/.exec(TILE_INK)?.map(Number) ?? [];
  const worst: Record<string, number> = {};
  for (const name of ORB_NAMES) {
    worst[name] = Number.POSITIVE_INFINITY;
    // Every point under the glyph: a disc half the tile across, in its middle.
    for (let x = 25; x <= 75; x++)
      for (let y = 25; y <= 75; y++) {
        if (Math.hypot(x - 50, y - 50) > 25) continue;
        const field = fieldAt(name, x, y);
        const ink = [r, g, b].map((c, i) => c * alpha + field[i] * (1 - alpha));
        const [light, dark] = [luminance(field), luminance(ink)].sort(
          (one, other) => other - one,
        );
        worst[name] = Math.min(worst[name], (light + 0.05) / (dark + 0.05));
      }
  }
  const below = Object.entries(worst)
    .filter(([, ratio]) => ratio < 3)
    .map(([name, ratio]) => `${name} ${ratio.toFixed(2)}:1`);
  expect(below).toEqual([]);
});
