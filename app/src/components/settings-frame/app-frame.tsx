import { useRouterState } from "@tanstack/react-router";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { inSettings } from "./places";
import { SettingsFrame } from "./settings-frame";

/**
 * THE APP'S PAGES IN THE NEW DESIGN, in the frame their place asks for: a page of Settings that lives
 * outside /settings (Connectors, Memory, Skills, your invitations: `SETTINGS_ELSEWHERE`) in Settings'
 * frame, with Settings' navigation and its entry lit, as the design draws it; every other page in the
 * app's frame, beside the chosen Bot's subthreads.
 */
export function RedesignAppFrame() {
  const settings = useRouterState({
    select: (state) => inSettings(state.location.pathname),
  });
  return settings ? <SettingsFrame /> : <RedesignFrame />;
}
