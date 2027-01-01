import { afterAll, mock } from "bun:test";

/**
 * A MODULE REPLACED FOR ONE TEST FILE, AND PUT BACK WHEN THAT FILE ENDS.
 *
 * `mock.module` replaces a module for the whole process, and bun cannot take it back: neither
 * `mock.restore()` nor the end of the file does (bun.com/docs/test/mocks: "mock.restore() doesn't
 * remove module mocks"). A plain `bun test` walks every file into one process, so a file that
 * replaced a module left it replaced for every file after it. bot-route-default-agent.test.tsx put a
 * stand-in for `@copilotkit/react-core/v2` in place, whose agent holds no messages, and every later
 * file that drew a real conversation failed on `agent.messages` (connection-lost-conversation,
 * failed-send-attachments, held-file-refused, help-handback and about eighty more), while each
 * passed alone. CI never saw it: its shards give each file a global of its own (scripts/test-ci.ts).
 *
 * So a file replaces a module only through here. What the module was before (the real one, or the
 * stand-in preload.ts keeps for every file) is read first, and when the file's tests are done it is
 * put back with `mock.module` again, which updates the module every importer already holds, as
 * bun's own guide does it ("afterAll(() => { mock.module(..., () => real); })"). The next file
 * starts with the module as it found it.
 *
 * Call it at the top of the test file itself, awaited: `await mockModuleForThisFile(...)`. A fixture
 * that replaces modules exports a function the file calls; a fixture that did it on import did it
 * only for the first file that imported it, since a module is evaluated once per process.
 *
 * `specifier` is a package name or an `@/` path: it is read from this folder, as the file's own
 * would be. `factory` is handed the module as it was, so a stand-in for one export can keep the
 * rest (`{ ...before, OneExport }`) and a component that reads another export still finds it.
 * app/tests/module-mocks-put-back.test.ts holds every file here to it.
 */
export async function mockModuleForThisFile(
  specifier: string,
  factory: (
    before: Record<string, unknown>,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<void> {
  if (specifier.startsWith("."))
    throw new Error(
      `mockModuleForThisFile("${specifier}"): give a package name or an @/ path, which reads the same from every file`,
    );
  const before: Record<string, unknown> = { ...(await import(specifier)) };
  mock.module(specifier, () => factory(before));
  afterAll(() => {
    mock.module(specifier, () => before);
  });
}
