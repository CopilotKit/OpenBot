// First, before anything else runs: Trusted Types' policies (lib/trusted-types.ts).
import "./lib/trusted-types";
// Second: storage held in memory where the browser refuses this page its own (lib/storage-fallback.ts).
import "./lib/storage-fallback";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { settleFromSetup } from "./lib/desktop/from-setup";
import { installAppErrorReporting } from "./lib/error-reporting";
import { guardSecondaryClicks } from "./lib/link-clicks";
import { markNativeShell } from "./lib/native-shell/shell";
import { markStagingIcons } from "./lib/page-icon";
import { surviveTranslators } from "./lib/page-translators";
import { queryClient } from "./query-client";
import { router } from "./router";
import "@copilotkit/react-core/v2/styles.css";
import "./styles.css";

// Before anything draws: a page the browser translates keeps working (lib/page-translators.ts).
surviveTranslators();

// Before anything draws, so an error the first screen throws is told to OpenBot too.
installAppErrorReporting();

// OpenBot Cloud's staging copy shows its icon in grey, so it is never taken for OpenBot Cloud.
markStagingIcons();

// On a Mac, Control-click opens the shortcut menu and nothing else: never a link, a row, or the
// system browser (lib/link-clicks.ts).
guardSecondaryClicks();

// Opened by OpenBot Desktop's setup: the first paint fades up from the window's ground, and only
// in the Desktop window (lib/desktop/from-setup.ts).
settleFromSetup();

// Inside the phone app's native shell: marked for the styles, as index.html did before the first
// paint (lib/native-shell/shell.ts), and worked out once for the app.
markNativeShell();

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("OpenBot could not find the application root element.");
}

/*
 * The artifacts host (`artifacts.open.bot/<id>`) serves this same page marked
 * `<meta name="openbot:surface" content="artifact-viewer" data-organization="…">`: it boots the
 * artifact's own page, in a chunk of its own, not the app (artifacts-host/boot.tsx).
 */
const artifactsHost = document.querySelector(
  'meta[name="openbot:surface"][content="artifact-viewer"]',
);

if (artifactsHost) {
  const organization = artifactsHost.getAttribute("data-organization")?.trim();
  void import("./artifacts-host/boot").then(({ bootArtifactsHost }) =>
    bootArtifactsHost(rootElement, organization ? organization : null),
  );
} else {
  createRoot(rootElement).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} context={{ queryClient }} />
      </QueryClientProvider>
    </StrictMode>,
  );
}
