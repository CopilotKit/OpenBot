import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * WHATEVER STARTS A BOT IS OFF WHILE OPENBOT IS READ-ONLY.
 *
 * The API says which operations are refused for want of a plan: the ones that answer 402. Every screen
 * that sends one has to ask first (`stopIfNeedsCard`, `stopIfReadOnly`, `useReadOnly`, or a `WorkButton`),
 * so a press says why it is off, in place of an error. A new operation that answers 402, or a new screen
 * that sends an old one, fails here until it asks.
 *
 * What slips past this is still refused by the server, and that refusal opens the same dialog
 * (licence-billing.test.tsx).
 */

const ROOT = join(import.meta.dir, "../..");
/** Asking, or sending only through the message box, which asks for whoever draws it. */
const ASKS =
  /\b(stopIfNeedsCard|stopIfReadOnly|useReadOnly)\(|<(WorkButton|WorkRow|Composer|ConversationView)\b/;

type Spec = {
  paths: Record<
    string,
    Record<string, { operationId?: string; responses?: object }>
  >;
};

async function refusedForWantOfAPlan(): Promise<string[]> {
  const spec = Bun.YAML.parse(
    await Bun.file(join(ROOT, "api/openapi.yaml")).text(),
  ) as Spec;
  return Object.values(spec.paths)
    .flatMap((path) => Object.values(path))
    .filter((operation) => "402" in (operation?.responses ?? {}))
    .map((operation) => operation.operationId ?? "");
}

async function sources(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for await (const file of new Glob("app/src/**/*.{ts,tsx}").scan(ROOT))
    if (!file.includes("/generated/"))
      files.set(
        file,
        // Without its imports and comments: a name there is no use of it.
        (await Bun.file(join(ROOT, file)).text())
          .replaceAll(/\/\*[\s\S]*?\*\//g, "")
          .replaceAll(/^\s*\/\/.*$/gm, "")
          .replaceAll(/^import [\s\S]*?;$/gm, ""),
      );
  return files;
}

const uses = (text: string, name: string) =>
  new RegExp(`\\b${name}\\b`).test(text);

/** What a file under lib exports whose own code uses `name`, straight or through a name of its own. */
function carriers(text: string, name: string): string[] {
  const parts = text.split(
    /^(?=(?:export )?(?:async )?(?:function|const|class) )/m,
  );
  const within = new Set([name]);
  const exported = new Set<string>();
  for (const used of within)
    for (const part of parts) {
      const declared =
        /^(export )?(?:async )?(?:function|const|class) (\w+)/m.exec(part);
      if (!declared?.[2] || declared[2] === used || !uses(part, used)) continue;
      if (declared[1]) exported.add(declared[2]);
      else within.add(declared[2]);
    }
  return [...exported];
}

test("every screen that sends what a plan is needed for asks first", async () => {
  const [operations, files] = await Promise.all([
    refusedForWantOfAPlan(),
    sources(),
  ]);
  expect(operations.length).toBeGreaterThan(5);

  const unasked: string[] = [];
  const sent: string[] = [];
  for (const operation of operations) {
    // From the operation out through lib to the screens that send it.
    const names = new Set([operation]);
    const screens = new Set<string>();
    for (const name of names)
      for (const [file, text] of files) {
        if (!uses(text, name)) continue;
        if (file.startsWith("app/src/lib/") && !ASKS.test(text))
          for (const carrier of carriers(text, name)) names.add(carrier);
        else screens.add(file);
      }
    if (screens.size > 0) sent.push(operation);
    for (const file of screens)
      if (!ASKS.test(files.get(file) ?? ""))
        unasked.push(`${operation}: ${file}`);
  }
  expect(unasked).toEqual([]);
  // Followed out to a screen, not lost on the way there.
  expect(sent.length).toBeGreaterThan(5);
});
