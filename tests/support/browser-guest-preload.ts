import { createRequire } from "node:module";
import {
  browserTestsAsked,
  macBrowserRefusal,
} from "../../scripts/local-browser/policy";

if (process.platform === "darwin") {
  // Fail before evaluating any opted-in test or its setup, including Bun child runs.
  browserTestsAsked();
  const require = createRequire(import.meta.url);
  let installed = false;
  try {
    installed = Boolean(require.resolve("playwright-core"));
  } catch (error) {
    if ((error as { code?: string }).code !== "MODULE_NOT_FOUND") throw error;
  }
  if (installed) {
    // Also catch a test that starts or attaches to a browser without using the opt-in.
    const { chromium, firefox, webkit } = await import("playwright-core");
    const refuse = (): never => {
      throw new Error(macBrowserRefusal);
    };
    for (const engine of [chromium, firefox, webkit]) {
      engine.launch = refuse;
      engine.launchServer = refuse;
      engine.launchPersistentContext = refuse;
      engine.connect = refuse;
      engine.connectOverCDP = refuse;
      engine.executablePath = refuse;
    }
  }
}
