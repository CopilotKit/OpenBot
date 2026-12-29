import { presses } from "./browser-bundle-shared";

/**
 * A page with one button that loads a module lazily, as the app loads a diagram's or a PDF's
 * library (browser-bundle.test.ts). The press counts on a module the lazy one reads too, so the page
 * shows whether both got the same one.
 */
const button = document.createElement("button");
button.textContent = "Load the rest";
const output = document.createElement("p");
output.setAttribute("role", "status");
const log = document.createElement("p");
log.setAttribute("role", "log");
button.addEventListener("click", async () => {
  presses.count += 1;
  const { drawLazy, startWorker } = await import("./browser-bundle-lazy");
  drawLazy(output);
  startWorker(log);
});
document.body.append(button, output, log);
