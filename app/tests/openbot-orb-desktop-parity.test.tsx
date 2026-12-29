import { expect, test } from "bun:test";
import { OPENBOT_ORB_LOOK } from "@openbot/shared/orb";
import { renderToStaticMarkup } from "react-dom/server";
import { OrbArt } from "../../desktop/src/OrbArt";
import { BotOrbArt } from "../src/components/agents/bot-orb";
import { orbLook } from "../src/lib/orb-look";

/*
 * The web app and the Desktop setup window each draw the designers' orb from `shared/orb.ts`, with a
 * renderer of their own, because `shared/` has no React. The two must draw the same orb: the same
 * layers, gradients, stops and silk, at every size. Only the ids (each orb names its own) and the
 * class on the outer svg may differ.
 */
function normal(markup: string): string {
  // Each orb's ids start with its own prefix: the clip's id is the prefix and "c".
  const prefix = /<clipPath id="([^"]+)c"/.exec(markup)?.[1] ?? "";
  return markup
    .replaceAll(prefix, "ID")
    .replace(/class="[^"]*"/g, "")
    .replace(/ {2,}/g, " ");
}

test("Desktop's orb is the web app's, layer for layer, for OpenBot and for a Bot", () => {
  for (const look of [OPENBOT_ORB_LOOK, orbLook("expense-review")])
    for (const size of [22, 32, 100]) {
      const app = renderToStaticMarkup(<BotOrbArt look={look} size={size} />);
      const desktop = renderToStaticMarkup(<OrbArt look={look} size={size} />);
      expect(normal(desktop)).toBe(normal(app));
    }
});
