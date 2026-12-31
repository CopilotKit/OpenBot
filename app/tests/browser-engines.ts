import { requireBrowserGuest } from "../../scripts/local-browser/policy";
type BrowserFactory<T> = {
  launch(options?: { channel?: string }): Promise<T>;
};

/** The engines OPENBOT_APP_ENGINES names, Chromium when it names none. */
export function selectedEngines(
  selection: string | undefined,
): Set<"chromium" | "webkit"> {
  const selected = new Set<"chromium" | "webkit">();
  for (const engine of (selection?.trim() || "chromium").split(",")) {
    const name = engine.trim();
    if (name !== "chromium" && name !== "webkit") {
      throw new Error(`Unsupported browser engine: ${name}`);
    }
    selected.add(name);
  }
  return selected;
}

/**
 * Whether a real-browser test file that opens its own browsers, rather than the engines
 * OPENBOT_APP_ENGINES selects, runs: real-browser tests are asked for and Chromium is selected,
 * as it is by default. Such a file opens Chromium alone, or both engines itself. CI's cross-browser
 * list runs once per engine, so it runs there once, in the Chromium run, not twice.
 */
export function ownBrowsersAsked(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env.OPENBOT_APP_BROWSER === "1" &&
    selectedEngines(env.OPENBOT_APP_ENGINES).has("chromium")
  );
}

/** Launch only the selected engines. The caller retains cleanup ownership, including on failure. */
export async function launchBrowserEngines<T>(
  factories: Record<"chromium" | "webkit", BrowserFactory<T>>,
  selection: string | undefined,
  opened: [string, T][],
  platform = process.platform,
): Promise<void> {
  requireBrowserGuest(platform);
  for (const engine of selectedEngines(selection)) {
    // CI installs full Chromium without the headless shell.
    const browser =
      engine === "chromium"
        ? await factories.chromium.launch({ channel: "chromium" })
        : await factories.webkit.launch();
    opened.push([engine, browser]);
  }
}
