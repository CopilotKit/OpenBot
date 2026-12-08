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
