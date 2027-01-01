import { expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import app from "../app/package.json";
import root from "../package.json";

/**
 * The web app and CopilotKit run on one AG-UI, and so on one copy of each CopilotKit package.
 *
 * CopilotKit names one exact AG-UI, which can be older than the app's. Left to that, the install holds
 * two copies of `@copilotkit/core` and `@copilotkit/shared`, one for each AG-UI, and what one copy
 * keeps in memory the other never sees. Seen moving AG-UI alone: the first run sent with a new
 * conversation named fewer card catalogs than the same run sent by its screen
 * (app/tests/first-run-in-create-browser.test.tsx). package.json's `overrides` keep them on one, and
 * only under CopilotKit's packages, so no other workspace's own AG-UI pin moves with them.
 */
const APP = join(import.meta.dir, "../app");
const AG_UI = ["@ag-ui/client", "@ag-ui/core"] as const;

/** The folder a package is really installed in, as code in `from` loads it. */
const installed = (name: string, from: string) =>
  dirname(realpathSync(Bun.resolveSync(`${name}/package.json`, from)));
const version = (folder: string): string =>
  JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version;

test("every CopilotKit package is held to the app's AG-UI", () => {
  const held = Object.entries(root.overrides).filter(([name]) =>
    name.startsWith("@copilotkit/"),
  );
  expect(held.length).toBeGreaterThan(0);
  for (const [name, pins] of held)
    for (const agUi of AG_UI)
      expect(
        (pins as Record<string, string>)[agUi],
        `${agUi} under ${name}`,
      ).toBe(app.dependencies[agUi]);
});

test("the app and CopilotKit's React package load the same copies", () => {
  const react = installed("@copilotkit/react-core", APP);
  const core = installed("@copilotkit/core", APP);
  expect(installed("@copilotkit/core", react)).toBe(core);
  expect(installed("@copilotkit/shared", react)).toBe(
    installed("@copilotkit/shared", core),
  );
  for (const from of [APP, react, core])
    expect(version(installed("@ag-ui/client", from))).toBe(
      app.dependencies["@ag-ui/client"],
    );
});
