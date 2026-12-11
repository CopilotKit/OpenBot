import { expect } from "bun:test";
import { selectedEngines } from "./browser-engines";
import { test } from "./renderer-crash";

// A throwaway probe: proves a new real-browser file runs with no workflow edit. Never merged.
const asked = process.env.OPENBOT_APP_BROWSER === "1";

test.skipIf(!asked)("runs in the engine its run selects", () => {
  expect(selectedEngines(process.env.OPENBOT_APP_ENGINES).size).toBe(1);
});
