import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { watchDragRegions } from "./dragRegions";
import { startHeartbeat } from "./heartbeat";
import { isOnePasswordPickPage, OnePasswordPicker } from "./OnePasswordPicker";
import {
  PageErrorBoundary,
  PageErrorNotice,
  watchPageErrors,
} from "./PageError";
import {
  isSecurityFloorPage,
  SecurityFloorGate,
  SecurityFloorNotice,
} from "./SecurityFloor";
import { isShuttingDownPage, ShuttingDownWindow } from "./ShuttingDown";
import { EarlierGate } from "./Scv1Move";
import { isStatusPage, StatusWindow } from "./StatusWindow";
import "@fontsource-variable/inter";
import "./styles.css";
import "./setup-layout.css";
import "./setup-page-first.css";
import { UpdateOffer } from "./UpdateOffer";

/**
 * The main window's heartbeat, on every screen it shows (`heartbeat.ts`): setup, start and update,
 * the security floor's notice and Shutting down. A setup page that stops sending it is reloaded
 * once (`stall::PageWatch`), so it sits outside the error boundary: the problem sheet is a screen
 * that answers, and stays up until the person reloads.
 */
function SetupHeartbeat() {
  useEffect(() => startHeartbeat(), []);
  return null;
}

const root = document.getElementById("root");
if (!root)
  throw new Error("index.html has no #root for the window to render into.");

// Uncaught errors and unhandled rejections go to the Desktop log and its usage data (`page_error`),
// and the window says so (`PageErrorNotice`).
watchPageErrors();

const hash = window.location.hash;

// On macOS the main window's page runs under an overlay title bar and names what drags the window
// (`dragRegions.ts`). The Status window keeps the system's title bar.
if (!isStatusPage(hash)) watchDragRegions();

// Sent here by Quit: only the Shutting down screen, so none of setup's launch checks run again.
// The update offer sits beside the setup flow rather than inside it. `App` returns a different
// screen from a dozen places, and a banner that has to be added to each of them is a banner that
// will be missing from the next one somebody writes.
createRoot(root).render(
  <StrictMode>
    {/* The ground every screen sits on; see `.backdrop` in styles.css. */}
    <div className="backdrop" aria-hidden="true" />
    {/* The Status and 1Password windows are windows of their own, not the one the heartbeat speaks
        for (main.test.tsx). Both also sit outside SecurityFloorGate on purpose: the gate is the
        setup window's screen, and the 1Password window only answers a fill the desktop already
        started. */}
    {!isStatusPage(hash) && !isOnePasswordPickPage(hash) && <SetupHeartbeat />}
    <PageErrorBoundary>
      {isShuttingDownPage(hash) ? (
        <ShuttingDownWindow />
      ) : isStatusPage(hash) ? (
        <StatusWindow />
      ) : isOnePasswordPickPage(hash) ? (
        <OnePasswordPicker />
      ) : isSecurityFloorPage(hash) ? (
        <SecurityFloorNotice />
      ) : (
        <SecurityFloorGate>
          <UpdateOffer />
          {/* The earlier OpenBot the person went back to, when it is the one that runs, in place of
              setup, whose launch would start this one beside it (`Scv1Move.tsx`). */}
          <EarlierGate>
            <App />
          </EarlierGate>
        </SecurityFloorGate>
      )}
    </PageErrorBoundary>
    {/* Outside the boundary: it says what nothing on the screen caught (`watchPageErrors`). */}
    <PageErrorNotice />
  </StrictMode>,
);
