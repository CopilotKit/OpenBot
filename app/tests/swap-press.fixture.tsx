import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ComputerView } from "@/components/computer/computer-view";
import { ComputerPanelControl } from "@/components/computer/panel-control";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { PauseControl } from "@/skins/opendots/frame";

/**
 * Two controls that turn into their opposite in place, as a page of its own for swap-press-browser.test.tsx to bundle
 * and load in a browser:
 *
 *  - the new design's Computer panel (computer-panel.tsx draws the same two): the Bot's screen, and under it the block
 *    with Hand back or Take control;
 *  - the Pause that turns into Resume in the OpenDots look's top bar.
 *
 * Everything the server answers (who has the wheel, the computer, the Bot's lifecycle) comes from the test's routes.
 * The page has no sign-in in front of it, so it starts in `default`, the organization those routes answer for.
 * The app's own query client, as the panel's control store writes to it.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <main style={{ display: "grid", gap: 16, padding: 16 }}>
        <header style={{ display: "flex" }}>
          <PauseControl botId="fernhill-guide" name="Fernhill Guide" />
        </header>
        <section
          aria-label="Computer sidebar"
          className="computer-panel"
          style={{ width: "min(100%, 380px)" }}
        >
          <ComputerView
            active
            bare
            computerId="fernhill-guide"
            minWidth={0}
            name="Fernhill Guide"
            opensToDrive
          />
          <ComputerPanelControl botId="fernhill-guide" name="Fernhill Guide" />
        </section>
      </main>
    </QueryClientProvider>,
  );
