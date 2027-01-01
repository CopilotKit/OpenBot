import { afterAll, mock } from "bun:test";

/**
 * A MODULE REPLACED FOR ONE TEST FILE, AND PUT BACK WHEN THAT FILE ENDS: the desktop's copy of
 * app/tests/module-mock.ts, which its tests cannot import (the desktop's release jobs install only
 * desktop/).
 *
 * `mock.module` replaces a module for the whole process, and bun never takes it back ("mock.restore()
 * doesn't remove module mocks", bun.com/docs/test/mocks). A plain `bun test` runs every file in one
 * process, so a file's stand-in for `@tauri-apps/api/core` (and the invoke answers it scripted), or
 * for `./Mark`, stood in every file after it: a file that forgot its own passed on another's
 * answers, and only in that order. CI's shards give each file a global of its own
 * (scripts/test-ci.ts), so only a run in one process showed it.
 *
 * So a file replaces a module only through here. What the module was before is read first, and
 * when the file's tests are done it is put back with `mock.module` again, as bun's guide does it. A
 * module that cannot load under bun at all (`./marks`, which globs through Vite) is put back with
 * no exports, so a later file that forgot its own stand-in fails rather than borrowing this one.
 *
 * Call it at the top of the test file itself, awaited. `specifier` is a package name, or `./` for a
 * file in desktop/src, read from this folder as the test file's own would be.
 * app/tests/module-mocks-put-back.test.ts holds every desktop test file to it.
 */
export async function mockModuleForThisFile(
  specifier: string,
  factory: (
    before: Record<string, unknown>,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<void> {
  if (specifier.startsWith("../"))
    throw new Error(
      `mockModuleForThisFile("${specifier}"): give a package name or a ./ path in desktop/src`,
    );
  // A module that fails to load under bun is put back with nothing in it, as close to "fails" as a
  // put-back can be: a factory that threw would fail this file's afterAll instead.
  let before: Record<string, unknown> = {};
  try {
    before = { ...(await import(specifier)) };
  } catch {
    // Left empty: what a later importer of a module that cannot load finds.
  }
  mock.module(specifier, () => factory(before));
  afterAll(() => {
    mock.module(specifier, () => before);
  });
}
