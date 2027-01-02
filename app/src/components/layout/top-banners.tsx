import { type ReactNode, useState } from "react";
import { ImportReminderBanner } from "@/components/imports/import-reminder";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { UpdateBanner } from "@/components/layout/update-banner";
import { BillingBanner } from "@/components/licence/billing-bar";
import { MovedAppsBanner } from "@/components/moves/moved-apps-notice";
import { MovedBotKeysBanner } from "@/components/moves/moved-bot-keys-notice";
import { MovedElsewhereBanner } from "@/components/moves/moved-elsewhere-banner";
import { LeftOrganizationBanner } from "@/components/organizations/left-organization-banner";

import { BannerStrip } from "./top-banner";

/**
 * THE NEW DESIGN'S BANNER STRIP: every top banner, in one strip above the content lane, in today's
 * order. Each is drawn as a `TopBanner`, so each wears the design's banner (top-banner.css); the strip
 * takes no room while none shows. The rails toggle and the page sit under it, in the lane
 * (`RedesignFrame`), so a banner never sits under the toggle.
 *
 * app/tests/top-banners.test.ts reads this list: every banner in it draws through `TopBanner`.
 */
export function TopBanners({ children }: { children?: ReactNode }) {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <div data-slot="banner-strip" ref={setStrip}>
        <SupportSessionBanner />
        <BillingBanner />
        <ConnectionBanner />
        <LeftOrganizationBanner />
        <PlanBanner />
        <MovedElsewhereBanner />
        <MovedAppsBanner />
        <MovedBotKeysBanner />
        <ImportReminderBanner />
        <LicenceBanner />
        <UpdateBanner />
        <SelfHostBanner />
      </div>
      <BannerStrip value={strip}>{children}</BannerStrip>
    </>
  );
}
