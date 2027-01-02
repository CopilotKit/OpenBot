import { expect, test } from "bun:test";
import { basename, join } from "node:path";
import { NOT_INSTALLED } from "./not-installed";

/**
 * The settings tools' chat cards are drawn in every conversation, so whatever bundles a conversation
 * bundles them: the app's build, and every browser test that bundles the transcript with Bun. They
 * must never bring in what only the app's own build can load. The brand marks (lib/marks.ts) are
 * read with Vite's `import.meta.glob`, which a Bun bundle leaves as is and the browser can't run.
 *
 * FOUND IN CI. The person's-own connections card drew AI providers' tile, which reaches the marks;
 * once its card was registered, every Bun-bundled browser test that draws a conversation (approval
 * cards, a Bot's browse steps) failed with "import.meta.glob is not a function".
 *
 * A card may still load the marks when it draws them (the model card's picker does, with
 * `lazy(() => import(...))`): only what the cards bring in at load is held to this. So the bundle is
 * split, and what the entry point loads, following its static imports, must not hold the marks.
 */
test("the settings cards bundle without the app build's brand marks", async () => {
  const built = await Bun.build({
    splitting: true,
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
    external: NOT_INSTALLED,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    /*
     * Each chunk named after what it came from, not only its content's hash. FOUND IN CI: once the
     * docs card drew passages with the app's Markdown (which brings KaTeX's stylesheet), two inputs
     * made identical CSS, and Bun's default `chunk-[hash]` gave both one path: "Multiple files share
     * the same output path". The names change nothing about what the entry point loads.
     */
    naming: { chunk: "./[name]-[hash].[ext]" },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const byName = new Map(
    await Promise.all(
      built.outputs.map(
        async (output) => [basename(output.path), await output.text()] as const,
      ),
    ),
  );
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  // Every file loaded with the entry point: its static imports, followed; a dynamic import() is not.
  const loaded = new Set<string>();
  const visit = (name: string) => {
    if (loaded.has(name)) return;
    loaded.add(name);
    const text = byName.get(name) ?? "";
    for (const found of text.matchAll(
      /^\s*(?:import|export)\b[^;]*?["']\.\/([^"']+)["']/gm,
    ))
      if (found[1]) visit(basename(found[1]));
  };
  visit(basename(entry.path));
  const withMarks = [...loaded].filter((name) =>
    byName.get(name)?.includes("import.meta.glob"),
  );
  expect(withMarks).toEqual([]);
});
