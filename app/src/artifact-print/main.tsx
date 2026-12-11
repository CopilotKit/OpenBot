/**
 * The print page's entry (`artifact-print.html`): one artifact drawn for the export worker.
 *
 * No router, no sign-in, no app shell and no request of any kind. The worker sets the job on
 * `window` before this runs (contract.ts); opened any other way, the page says there is nothing to
 * print and marks itself as failed.
 */
import { mountPrint } from "./app";
import "./print.css";

const container = document.getElementById("root");
if (container) mountPrint(container, window.__OPENBOT_ARTIFACT_PRINT__);
