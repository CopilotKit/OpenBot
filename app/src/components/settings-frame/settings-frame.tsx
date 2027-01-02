import { RedesignFrame } from "@/components/redesign-shell/frame";
import { SettingsBehaviour } from "./behaviour";
import { SettingsNav } from "./settings-nav";

/**
 * SETTINGS IN THE NEW DESIGN: the app's frame (the Bot rail, the page) with Settings' navigation in
 * the second column, for Settings and Admin alike. Admin settings is one entry of that navigation,
 * and its pages sit under it. On a phone the frame's phone shell draws its tab bar at the foot, with
 * Account current (redesign-phone/phone-shell.tsx).
 */
export function SettingsFrame() {
  return (
    <RedesignFrame
      list={
        <>
          <SettingsNav />
          <SettingsBehaviour />
        </>
      }
    />
  );
}
