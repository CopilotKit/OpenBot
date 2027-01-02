import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  DESKTOP_DOWNLOAD_URL,
  useOffersDesktopApp,
} from "@/components/app-sidebar/desktop-app-item";
import { useSaveTroubleshootingLogs } from "@/components/app-sidebar/troubleshooting-logs-item";
import {
  IconBug,
  IconChevronRight,
  IconDeviceDesktopDown,
  IconExternalLink,
  IconInfoCircle,
  IconLayoutGrid,
  IconLifebuoy,
} from "@/components/icons";
import { useShownVersion } from "@/components/layout/openbot-version";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { KeyboardShortcutRows } from "@/components/settings/keyboard-shortcuts";
import { inSettings } from "@/components/settings-frame/places";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { reportedFrom } from "@/lib/bug-reports/from";
import { useOffersBugReports } from "@/lib/deployment/queries";
import { appPageBeforeSettings } from "@/lib/history-trail";
import { KEYBOARD_SHORTCUTS_SECTION } from "@/lib/hotkeys/hotkeys";

export const Route = createFileRoute("/_authed/settings/help")({
  component: RouteComponent,
});

/**
 * HELP, opened from Help on General in the new design: what the account menu's Help holds (Report a
 * bug, Get the desktop app, Get troubleshooting logs), the Components gallery, the keyboard shortcuts,
 * and which OpenBot this is. Each row does the real thing: nothing here is a stand-in.
 */
function RouteComponent() {
  const reports = useOffersBugReports();
  /*
   * The page a report from here says it happened on: the last page of the app before Settings, as
   * today's account menu sent the page under it. Help is only the way to the report. Opened from a
   * link, with no page of the app before it, the report names none.
   */
  const router = useRouter();
  const before = appPageBeforeSettings(router, inSettings);
  const desktop = useOffersDesktopApp();
  const logs = useSaveTroubleshootingLogs();
  const { name, version } = useShownVersion();

  const rows: ReactNode[] = [
    reports ? (
      <Item
        data-pref="report"
        key="report"
        render={(props) => (
          <Link
            search={{ ...reportedFrom(before), back: "/settings/help" }}
            to="/report-a-bug"
            {...props}
          />
        )}
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconBug />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Report a bug</ItemTitle>
        </ItemContent>
        <IconChevronRight className="icon-chevron-right" />
      </Item>
    ) : null,
    desktop ? (
      <Item
        data-pref="desktop"
        key="desktop"
        render={
          <a
            href={DESKTOP_DOWNLOAD_URL}
            rel="noopener noreferrer"
            target="_blank"
          />
        }
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconDeviceDesktopDown />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Get the desktop app</ItemTitle>
        </ItemContent>
        <IconExternalLink className="icon-chevron-right" />
      </Item>
    ) : null,
    <Item
      data-pref="logs"
      key="logs"
      render={
        <button disabled={logs.saving} onClick={logs.save} type="button" />
      }
      size="sm"
    >
      <ItemMedia variant="icon">
        <IconLifebuoy />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Get troubleshooting logs</ItemTitle>
      </ItemContent>
    </Item>,
    // What a Bot can draw in a conversation: today's Settings → OpenBot → Components gallery.
    <Item
      data-pref="components-gallery"
      key="components-gallery"
      render={(props) => <Link to="/settings/components-gallery" {...props} />}
      size="sm"
    >
      <ItemMedia variant="icon">
        <IconLayoutGrid />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Components gallery</ItemTitle>
      </ItemContent>
      <IconChevronRight className="icon-chevron-right" />
    </Item>,
  ].filter(Boolean);

  return (
    <PageShell title="Help">
      <PageSection>
        <PageRows>{rows}</PageRows>
      </PageSection>
      <PageSection id={KEYBOARD_SHORTCUTS_SECTION} title="Keyboard shortcuts">
        <KeyboardShortcutRows />
      </PageSection>
      {version ? (
        <PageSection title="About">
          <PageRows>
            <Item data-row="help-version" size="sm">
              <ItemMedia variant="icon">
                <IconInfoCircle />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>{version}</ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
    </PageShell>
  );
}
