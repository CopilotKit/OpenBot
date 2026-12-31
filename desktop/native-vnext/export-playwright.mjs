// Where the native runtime's OpenBot server loads Playwright from to draw an artifact as a PDF, a
// PNG or a page picture (OPENBOT_EXPORT_PLAYWRIGHT). It is the runtime's playwright-core, the
// version Regular's image installs, with one change.
//
// The server launches Chromium by channel ("chromium"), because Regular's image installs only the
// full Chrome for Testing build. The native runtime ships Playwright's headless shell instead: one
// folder of plain files, so each one can be signed and listed in the runtime's manifest, where the
// full build is an app bundle. A headless launch with no channel is what starts the headless
// shell, so that channel is dropped here. Every other launch, and everything else, is unchanged.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwright = require("./playwright-core/index.js");
const launch = playwright.chromium.launch.bind(playwright.chromium);

playwright.chromium.launch = (options = {}) => {
  const { channel, ...rest } = options;
  const shell = channel === "chromium" && rest.headless !== false;
  return launch(shell ? rest : options);
};

export const chromium = playwright.chromium;
export default playwright;
