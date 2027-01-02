import { act } from "@testing-library/react";
import { preloadPanelViews } from "@/components/redesign-shell/side-panel/lazy-view";

/**
 * THE SIDE PANEL'S VIEWS HAVE LOADED, as they have on a person's page before they press anything.
 *
 * The new design's frame warms every panel view once it has drawn (lazy-view.ts), so a panel opened
 * later draws at once. A test presses far sooner than a person, and a press that opens a panel whose
 * view is still loading suspends inside the press's `act`, which drops that render
 * (./dropped-suspense.ts): the panel's body never draws. Await this after drawing the frame and
 * before the first press that opens a panel. It waits on the same loads the frame started, inside an
 * async act, so what they finish is drawn before the test goes on.
 */
export async function panelViewsLoaded(): Promise<void> {
  await act(() => preloadPanelViews());
}
