import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { finishNamed } from "@openbot/tokens/finishes";
import { act, cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";
import { orbLook } from "@/lib/orb-look";

/**
 * A BOT'S ORB IS DRAWN IN ITS FINISH IN THE NEW DESIGN, AND EXACTLY AS TODAY WITHOUT IT.
 *
 * In the new design (`data-redesign` on `<html>`, OpenBot's own look) a Bot's orb is painted in its
 * finish: the one it saved, else the one named like its seed's palette, with the paint for the
 * page's light or dark. A material (Marble, the metals) adds its lighting, with grey silk drawn ahead
 * of time and no SVG filter. Switching theme or design repaints the same drawing: the orb's element
 * and its svg stay, so whatever runs on them (a live orb's breathing) carries on.
 *
 * Rendered through the real component into happy-dom; the marks are set on `<html>` as the theme
 * provider (`.dark`), RedesignRoot (`data-redesign`) and a skin (`data-skin`) set them.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => {
  cleanup();
  const root = document.documentElement;
  root.classList.remove("dark");
  delete root.dataset.redesign;
  delete root.dataset.skin;
});

const SEED = "agent_0b7f2a3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c";

/** `#RRGGBB` as the orb's `rgb(r,g,b)`. */
const rgb = (hex: string) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255})`;
};

function drawn(container: HTMLElement) {
  const orb = container.querySelector<HTMLElement>(".bot-orb");
  const svg = orb?.querySelector("svg");
  if (!orb || !svg) throw new Error("no orb drawn");
  const stops = (suffix: string) =>
    [
      ...svg.querySelectorAll(`radialGradient[id$="${suffix}"] stop`),
    ] as SVGStopElement[];
  return {
    orb,
    svg,
    palette: orb.dataset.palette,
    ground: stops("s").map((stop) => stop.getAttribute("stop-color")),
    lightOpacity: stops("l")[0]?.getAttribute("stop-opacity") ?? null,
    lit: ["sweep", "glint", "bevel"].filter(
      (layer) => svg.querySelector(`rect[fill$="${layer})"]`) !== null,
    ),
    silk: svg.querySelector("image")?.getAttribute("href") ?? "",
    filtered: svg.querySelector("[filter], filter") !== null,
  };
}

async function mark(on: { dark?: boolean; redesign?: boolean; skin?: string }) {
  await act(async () => {
    const root = document.documentElement;
    if (on.dark !== undefined) root.classList.toggle("dark", on.dark);
    if (on.redesign === true) root.dataset.redesign = "";
    if (on.redesign === false) delete root.dataset.redesign;
    if (on.skin) root.dataset.skin = on.skin;
  });
}

describe("a Bot's orb and its finish", () => {
  test("without the new design it is drawn as today, from its seed's palette", async () => {
    const { container } = render(
      <BotOrb finish={null} name="Travel" seed={SEED} />,
    );
    const orb = drawn(container);
    const look = orbLook(SEED);
    expect(orb.palette).toBe(look.name);
    expect(orb.ground).toEqual([
      `rgb(${look.silk.from.join(",")})`,
      `rgb(${look.silk.to.join(",")})`,
    ]);
    expect(orb.lightOpacity).toBeNull();
    expect(orb.lit).toEqual([]);
  });

  test("in the new design a Bot nobody chose for wears its seed's finish, in light and in dark", async () => {
    await mark({ redesign: true });
    const { container } = render(
      <BotOrb finish={null} name="Travel" seed={SEED} />,
    );
    const finish = finishNamed(orbLook(SEED).name);
    if (!finish) throw new Error("no finish for the seed");
    const light = drawn(container);
    expect(light.palette).toBe(finish.name);
    expect(light.ground).toEqual([
      rgb(finish.light.sphere.from),
      rgb(finish.light.sphere.to),
    ]);
    expect(Number(light.lightOpacity)).toBe(finish.light.sphere.light);

    await mark({ dark: true });
    const dark = drawn(container);
    expect(dark.ground).toEqual([
      rgb(finish.dark.sphere.from),
      rgb(finish.dark.sphere.to),
    ]);
    expect(Number(dark.lightOpacity)).toBe(finish.dark.sphere.light);
    // Repainted in place: the same orb and the same drawing.
    expect(dark.orb).toBe(light.orb);
    expect(dark.svg).toBe(light.svg);
  });

  test("a saved finish wins, and a name this app doesn't know is drawn as the seed's", async () => {
    await mark({ redesign: true });
    const chosen = render(<BotOrb finish="ruby" name="Travel" seed={SEED} />);
    expect(drawn(chosen.container).palette).toBe("ruby");
    const unknown = render(
      <BotOrb finish="aurora" name="Travel" seed={SEED} />,
    );
    expect(drawn(unknown.container).palette).toBe(orbLook(SEED).name);
  });

  test("a metal is lit, with grey silk and no filter on the orb", async () => {
    await mark({ redesign: true });
    for (const name of ["white", "silver", "gold", "bronze", "black"]) {
      const { container, unmount } = render(
        <BotOrb finish={name} name="Travel" seed={SEED} size={28} />,
      );
      const orb = drawn(container);
      expect({ name, lit: orb.lit }).toEqual({
        name,
        lit: ["sweep", "glint", "bevel"],
      });
      expect({ name, grey: /metal-(96|118)/.test(orb.silk) }).toEqual({
        name,
        grey: true,
      });
      expect({ name, filtered: orb.filtered }).toEqual({
        name,
        filtered: false,
      });
      unmount();
    }
    const colour = render(<BotOrb finish="ruby" name="Travel" seed={SEED} />);
    expect(drawn(colour.container).lit).toEqual([]);
  });

  test("turning the new design on and off repaints the same drawing", async () => {
    const { container } = render(
      <BotOrb finish="cobalt" name="Travel" seed={SEED} state="working" />,
    );
    const before = drawn(container);
    await mark({ redesign: true });
    const after = drawn(container);
    expect(after.palette).toBe("cobalt");
    expect(after.svg).toBe(before.svg);
    expect(after.orb.dataset.variant).toBe("live");
    await mark({ redesign: false });
    expect(drawn(container).palette).toBe(orbLook(SEED).name);
  });

  /*
   * A skin is a variant of the new design, so under the switch its Bots wear their finishes as the
   * default skin's do; without the switch a skin keeps today's orb. Before 1.5's skins, a skin kept
   * today's orb under the switch too, so a person with a skin never saw their Bots' finishes.
   */
  for (const skin of ["openduet", "opendots", "openfuse"]) {
    test(`${skin}: the finish under the new design, today's orb without it`, async () => {
      await mark({ redesign: true, skin });
      const { container, unmount } = render(
        <BotOrb finish="gold" name="Travel" seed={SEED} />,
      );
      expect(drawn(container).palette).toBe("gold");
      unmount();
      await mark({ redesign: false, skin });
      const today = render(<BotOrb finish="gold" name="Travel" seed={SEED} />);
      expect(drawn(today.container).palette).toBe(orbLook(SEED).name);
    });
  }
});
