/**
 * Writes the phone's copies of what it reads from shared/.
 *
 * OpenBot Mobile is a package of its own and doesn't import shared/ (mobile/AGENTS.md), so what it needs from
 * there is written into mobile/src/shared-copy/ by this script and committed, as the color scheme's copies are
 * (tokens/generate.ts). Never edit a copy: change shared/ and run `bun run mobile:shared`.
 * mobile/tests/tool-name-copy.test.ts fails when a copy no longer says what shared/ says.
 *
 * - tool-name.js: `readToolName`, a tool call's name in words ("Asking you", "Asked you"), and
 *   `researchRoleOfToolName`, whether a call searches the web or reads pages, with everything they read from
 *   shared/ bundled in, so a step a Bot takes reads on the phone as it does in the web app.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "mobile", "src", "shared-copy");
const entry = join(out, ".entry.ts");

const HEADER = `/**
 * Written by scripts/generate-mobile-shared.ts from shared/tool-name.ts and shared/research.ts. Do not edit: change shared/ and run
 * \`bun run mobile:shared\`.
 */
`;

await mkdir(out, { recursive: true });
await writeFile(
  entry,
  'export { researchRoleOfToolName } from "../../../shared/research";\nexport { readToolName } from "../../../shared/tool-name";\n',
);
try {
  const built = await Bun.build({
    entrypoints: [entry],
    format: "esm",
    target: "browser",
    minify: false,
  });
  if (!built.success) {
    for (const log of built.logs) console.error(log);
    process.exit(1);
  }
  const code = await built.outputs[0]?.text();
  if (!code) throw new Error("Nothing was built.");
  // The bundler names each source by its path on this computer in a comment: left out, so the copy is the same
  // wherever it is written.
  const clean = code
    .split("\n")
    .filter((line) => !/^\/\/ .*\.ts$/.test(line))
    .join("\n");
  await writeFile(join(out, "tool-name.js"), `${HEADER}${clean}`);
} finally {
  await rm(entry, { force: true });
}
console.log("Wrote mobile/src/shared-copy/tool-name.js");
