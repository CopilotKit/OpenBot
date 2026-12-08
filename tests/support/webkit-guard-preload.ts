/**
 * Every `bun test` run on a Mac outside CI hands its test files a WebKit that will not film a window
 * and keeps the display awake while it runs, so a test run cannot crash the Mac's WindowServer and
 * log the person out (macos-webkit.ts says why). Elsewhere, CI included, it does nothing and loads
 * nothing.
 */
import { installWebkitGuard } from "./macos-webkit";

await installWebkitGuard();
