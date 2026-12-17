import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

setDefaultTimeout(15_000);

/**
 * Every interface a Bot generates is drawn through `SandboxedFrame` (lib/copilot/sandboxed-frame.tsx),
 * which gives CopilotKit's frame a policy that loads no picture from another host. A screen that
 * drew CopilotKit's renderer itself would draw the interface without it, and its pictures would load
 * with no click, as the Playground's preview, its gallery tile and a published component's card all
 * did before. So no file under app/src but that one names the renderer, and the provider registers
 * the frame's activity renderer, so the transcript and the canvas draw through it too.
 */
const SRC = join(import.meta.dir, "..", "src");
const FRAME = "lib/copilot/sandboxed-frame.tsx";

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("only the sandboxed frame draws CopilotKit's frame for a generated interface", () => {
  const drawing = files(SRC)
    .filter((path) =>
      readFileSync(path, "utf8").includes("OpenGenerativeUIActivityRenderer"),
    )
    .map((path) => relative(SRC, path));
  expect(drawing).toEqual([FRAME]);
});

test("the provider registers the sandboxed frame's activity renderer", () => {
  const provider = readFileSync(
    join(SRC, "lib", "copilot", "provider.tsx"),
    "utf8",
  );
  expect(provider).toContain(
    "renderActivityMessages={SANDBOXED_FRAME_RENDERERS}",
  );
});
