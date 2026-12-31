import { RedesignFrame } from "@/components/redesign-shell/frame";
import { SettingsBehaviour } from "./behaviour";
import { SettingsNav } from "./settings-nav";

/**
 * SETTINGS IN THE NEW DESIGN: the app's frame (the Bot rail, the page) with Settings' navigation in
 * the second column, for Settings and Admin alike. Admin settings is one entry of that navigation,
 * and its pages sit under it. On a phone, the phone's tab bar sits at the foot with Account current.
 */
export function SettingsFrame() {
  return (
    <RedesignFrame
      foot={<SettingsPhoneTabs />}
      list={
        <>
          <SettingsNav />
          <SettingsBehaviour />
        </>
      }
    />
  );
}

/**
 * WHERE THE PHONE'S TAB BAR GOES in Settings: the phone shell's `PhoneTabBar` with Account current,
 * shown on a phone only. The phone shell is not in this branch yet, so this draws nothing; once it
 * is, it renders `<PhoneTabBar current="account" onTab={...} />` here.
 */
function SettingsPhoneTabs() {
  return null;
}
