import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

/*
 * Mastra rebranded in November 2025 (mastra.ai/blog/rebrand). The orb the icon sets still carry is
 * the old mark, and the New Bot sheet showed it beside Mastra's name.
 * The current mark is the glyph inside Mastra's own favicon, so the vendored file holds that glyph's
 * path exactly as published and this pins it: anyone can re-fetch the source and compare the hash.
 *
 *   curl -s https://mastra.ai/favicon/new-brand/icon.svg
 *   (the white path; its `d` attribute hashes to the value below)
 */
const OFFICIAL_GLYPH_SHA256 =
  "ef16163e97a2014cc732ed66437a27c7ba955662d28923f231a5428ede499d5a";

/** The start of the old orb's outline, as @lobehub/icons-static-svg@1.103.0 still ships it. */
const OLD_ORB = "M11.99.083c6.575 0 11.905 5.332 11.905 11.907";

const svg = await Bun.file(`${import.meta.dir}/marks/mastra.svg`).text();

test("Mastra's mark is the current one from Mastra's own site, not the old orb", () => {
  expect(svg).not.toContain(OLD_ORB);
  const paths = [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]);
  expect(paths).toHaveLength(1);
  const hash = createHash("sha256")
    .update(paths[0] ?? "")
    .digest("hex");
  expect(hash).toBe(OFFICIAL_GLYPH_SHA256);
});

test("Mastra's mark is drawn like the other single-colour marks", () => {
  expect(svg).toContain('viewBox="0 0 24 24"');
  expect(svg).toContain('fill="currentColor"');
  expect(svg).toContain('width="1em"');
  expect(svg).toContain("<title>Mastra</title>");
});

/*
 * Privatemode AI supplied its own mark for this use (`logo-pmai-bare.svg`, 2026-12-07). The file
 * keeps that path exactly as supplied and this pins it, so a later edit can't quietly redraw it.
 */
const PRIVATEMODE_AI_PATH_SHA256 =
  "822c179f56de1f7fa72b00c5916d15455a3dde2f0c45b4ec9bef54d0ea6074a3";

const privatemode = await Bun.file(
  `${import.meta.dir}/marks/privatemode.svg`,
).text();

test("Privatemode AI's mark is the one Privatemode AI supplied, drawn like the other single-colour marks", () => {
  const paths = [...privatemode.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]);
  expect(paths).toHaveLength(1);
  const hash = createHash("sha256")
    .update(paths[0] ?? "")
    .digest("hex");
  expect(hash).toBe(PRIVATEMODE_AI_PATH_SHA256);
  expect(privatemode).toContain('fill="currentColor"');
  expect(privatemode).toContain('width="1em"');
  expect(privatemode).toContain("<title>Privatemode AI</title>");
});

/*
 * OpenRouter's glyph and LiteLLM's monogram, each exactly as its owner publishes it: OpenRouter's
 * brand page (openrouter.ai/brand, `glyph-ink.svg`) asks that its marks are not recoloured or
 * remixed, and LiteLLM's comes from its own repository. These pin every path and the colour, so a
 * later edit can't quietly redraw either. Re-fetch and compare:
 *
 *   curl -s https://openrouter.ai/brand/logos/transparent/glyph/svg/glyph-ink.svg
 *   curl -s https://raw.githubusercontent.com/BerriAI/litellm/main/litellm/ui/litellm-dashboard/public/assets/logos/litellm_monogram.svg
 */
const OFFICIAL: Record<string, { title: string; fill: string; paths: string[] }> =
  {
    openrouter: {
      title: "OpenRouter",
      fill: "#03080A",
      paths: [
        "ac39b3dfc86bc22ba314809db25a2f9f7f93eab3ad29760198beac013d5f5ebb",
      ],
    },
    litellm: {
      title: "LiteLLM",
      fill: "#0117be",
      paths: [
        "122f76c461875493ff7969c03f662e256368af468bdce71798da332b1e3cdd29",
        "34bd7f91b8e9c393a14474178fde1295549a54db1abaea2af005ff6ce8d04c74",
        "7311bd86977fbed40d0450d67776e616c62c7ed548fcd92ff4d9aecb57e134fe",
        "f38067f41694af6717fab71e43b7e9841bc78705c63a4178a991783154467495",
        "7535b0a5ce0c3b1132c71937ea5406490c5ed75d47315de2f0d14fcddbe70463",
        "39078b11aacb7d4c0ad71a6579718744814e01d626c6b0c58bd32519dcfa71a7",
        "4b076b0c3c0ce36fbc4d9c9d1ffad68fd9109ca698ef4aa5324ba390070b3d56",
      ],
    },
  };

for (const [id, official] of Object.entries(OFFICIAL)) {
  test(`${official.title}'s mark is its owner's own, in its own colour, sized like the other marks`, async () => {
    const svg = await Bun.file(`${import.meta.dir}/marks/${id}.svg`).text();
    const hashes = [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) =>
      createHash("sha256")
        .update(m[1] ?? "")
        .digest("hex"),
    );
    expect(hashes).toEqual(official.paths);
    expect(svg).toContain(`fill="${official.fill}"`);
    expect(svg).toContain('width="1em"');
    expect(svg).toContain(`<title>${official.title}</title>`);
    // Square, so it sits in a square tile at the size every other mark does.
    const box = /viewBox="([^"]+)"/.exec(svg)?.[1]?.split(" ").map(Number);
    expect(box?.[2]).toBe(box?.[3]);
  });
}
