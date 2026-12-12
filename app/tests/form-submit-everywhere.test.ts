import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * EVERY FORM SUBMITS THROUGH `submitForm` (lib/form-submit.ts).
 *
 * TanStack Form's `handleSubmit` rethrows what its `onSubmit` threw, so a form that called it bare
 * showed the server's refusal under its fields AND threw it into the page, where the app reported it
 * as a crash: production's "ClientError: Couldn't find tools called google-drive/…" from the skill
 * editor. Five forms did. `submitForm` keeps the refusal on the form and still lets anything else
 * through. This holds every form to it, the next one included.
 */

const SRC = join(import.meta.dir, "..", "src");
const HELPER = join("lib", "form-submit.ts");

test("no form calls handleSubmit itself: each goes through submitForm", async () => {
  const bare: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC)) {
    if (file === HELPER) continue;
    const lines = readFileSync(join(SRC, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/\.handleSubmit\(\)/.test(line)) bare.push(`${file}:${index + 1}`);
    });
  }
  expect(bare).toEqual([]);
});

test("the scan finds the forms it guards", async () => {
  let through = 0;
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC))
    if (readFileSync(join(SRC, file), "utf8").includes("submitForm(form)"))
      through += 1;
  // The skill, credential, host token, routine (new and edit), team and add-server forms.
  expect(through).toBeGreaterThanOrEqual(7);
});
