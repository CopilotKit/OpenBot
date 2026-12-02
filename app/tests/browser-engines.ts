type BrowserFactory<T> = {
  launch(options?: { channel?: string }): Promise<T>;
};

/** Launch only the selected engines. The caller retains cleanup ownership, including on failure. */
export async function launchBrowserEngines<T>(
  factories: Record<"chromium" | "webkit", BrowserFactory<T>>,
  selection: string | undefined,
  opened: [string, T][],
): Promise<void> {
  const selected = new Set(
    (selection?.trim() || "chromium").split(",").map((engine) => engine.trim()),
  );
  for (const engine of selected) {
    if (engine !== "chromium" && engine !== "webkit") {
      throw new Error(`Unsupported browser engine: ${engine}`);
    }
    // CI installs full Chromium without the headless shell.
    const browser =
      engine === "chromium"
        ? await factories.chromium.launch({ channel: "chromium" })
        : await factories.webkit.launch();
    opened.push([engine, browser]);
  }
}
