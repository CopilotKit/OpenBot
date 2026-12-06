import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * The settings tools' chat cards are drawn in every conversation, so whatever bundles a conversation
 * bundles them: the app's build, and every browser test that bundles the transcript with Bun. They
 * must never bring in what only the app's own build can load. The brand marks (lib/marks.ts) are
 * read with Vite's `import.meta.glob`, which a Bun bundle leaves as is and the browser can't run.
 *
 * FOUND IN CI. The person's-own connections card drew AI providers' tile, which reaches the marks;
 * once its card was registered, every Bun-bundled browser test that draws a conversation (approval
 * cards, a Bot's browse steps) failed with "import.meta.glob is not a function".
 */
test("the settings cards bundle without the app build's brand marks", async () => {
  const built = await Bun.build({
    entrypoints: [
      join(
        import.meta.dir,
        "..",
        "src",
        "components",
        "settings-tools",
        "settings-tool-card.tsx",
      ),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  expect(await script.text()).not.toContain("import.meta.glob");
});
