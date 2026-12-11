// ci-reads: shared/marks/*.svg
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { PROVIDER_BRANDS, type ProviderBrand } from "./ai-provider-brands";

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
const OFFICIAL: Record<
  string,
  { title: string; fill: string; paths: string[] }
> = {
  /*
   * OpenAI's Blossom, black (OAI_OpenAI-Blossom_Black.svg in https://cdn.openai.com/brand/openai-logos.zip,
   * from https://openai.com/brand/), and Anthropic's symbol in Slate ("Anthropic symbol - Slate.svg"
   * in the press kit at https://www.anthropic.com/press-kit). Paths and colours verbatim; only the
   * view box is squared around the symbol. Until 2026-12-10 both were @lobehub/icons copies redrawn
   * in currentColor.
   */
  openai: {
    title: "OpenAI",
    fill: "black",
    paths: ["68f124fd05f3b1a4783d1a941d7f0ece8da163532cb23d24799fcc4ee53d7f60"],
  },
  anthropic: {
    title: "Anthropic",
    fill: "#141413",
    paths: [
      "9a15b0f2a679ce61ba255f345493469bc738e3a80072168d6704466995fb8a85",
      "e28055e974b533dc238486d1587b3ce9a4941bd79d84ddb4ccedf4815a096abe",
    ],
  },
  openrouter: {
    title: "OpenRouter",
    fill: "#03080A",
    paths: ["ac39b3dfc86bc22ba314809db25a2f9f7f93eab3ad29760198beac013d5f5ebb"],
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

/*
 * Every AI provider's mark, as shared/ai-provider-brands.ts names it, is pinned here by its
 * artwork's hash: the ones above, TrustedRouter's from its media kit, and Cloudflare's (still the
 * lobehub copy, named so in that file). A provider with no mark says why, and draws no other file.
 */
const PINNED_ELSEWHERE: Record<string, string[]> = {
  trustedrouter: [
    "7e3b7b0f520d353fdd535897ef89343a53124ddac039795d5c6cd28b68bf5e06",
    "954a3be35b40dd471ea398501e45b61f4f29a05fe492f938ddfde4199dfa144d",
  ],
  privatemode: [PRIVATEMODE_AI_PATH_SHA256],
  cloudflare: [
    "b2f3b9fdc932f10046396ac40b1b3080cd47e1439e7557233cf371170970e133",
    "ee5ab433976bb99f34b829309ba76582cc12ecb306f4b1ed281df9e4438adb93",
  ],
};

for (const brand of Object.values(PROVIDER_BRANDS) as ProviderBrand[]) {
  test(`${brand.name}'s mark is its owner's, pinned by hash, or it has none and says why`, async () => {
    if (brand.mark === null) {
      expect(brand.noMark?.length ?? 0).toBeGreaterThan(0);
      return;
    }
    const pinned =
      OFFICIAL[brand.mark]?.paths ?? PINNED_ELSEWHERE[brand.mark] ?? null;
    expect(pinned).not.toBeNull();
    const svg = await Bun.file(
      `${import.meta.dir}/marks/${brand.mark}.svg`,
    ).text();
    const hashes = [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) =>
      createHash("sha256")
        .update(m[1] ?? "")
        .digest("hex"),
    );
    expect(hashes).toEqual(pinned ?? []);
    expect(svg).toContain(`<title>${brand.name}</title>`);
  });
}
