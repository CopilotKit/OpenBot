import { Link, type LinkOptions, useRouterState } from "@tanstack/react-router";
import { useCallback } from "react";
import { useAdminSections } from "@/components/admin/admin-sections";
import { SectionStrip } from "@/components/app-sidebar/section-strip";
import { RailSidebar } from "@/components/layout/rail-sidebar";
import { SectionPanel } from "@/components/layout/section-panel";
import { usePendingRequestCounts } from "@/components/plugins/access-requests";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { managePaths } from "@/lib/manage-paths";
import { isBotAdminPath } from "@/lib/sections";

/** Admin's Apps page, where requests for apps are answered. */
const APPS_TO = managePaths("team").plugins().to;
const adminLinkOptions = { to: "/admin" } satisfies LinkOptions;

/**
 * Admin's rail: Overview, then the same groups, in the same order, as the overview page. Both draw
 * `useAdminSections()`, because the grouping is the only navigation help this screen offers, and two
 * orderings of the same links is worse than either one.
 */
export function AdminSidebar() {
  const sections = useAdminSections();
  const inBotAdmin = useRouterState({
    select: (state) => isBotAdminPath(state.location.pathname),
  });
  const hasBots = sections.some(({ items }) =>
    items.some(({ linkOptions }) => linkOptions.to === "/bot-admin"),
  );
  // The Organization group can sit below the fold. Keep the selected Bots row in view.
  const revealBots = useCallback(
    (panel: HTMLDivElement | null) => {
      if (!inBotAdmin || !hasBots) return;
      const link = panel?.querySelector('a[href="/bot-admin"]');
      if (link && getComputedStyle(link).visibility === "visible") {
        link.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    },
    [hasBots, inBotAdmin],
  );
  /*
   * Requests waiting for an admin, on Apps, where they are answered. Kept fresh while OpenBot is
   * open by `AccessRequestWatch`, which reads the same list on a timer and on focus.
   */
  const waiting = usePendingRequestCounts()?.total ?? 0;
  return (
    <RailSidebar rail={<SectionStrip area="admin" />}>
      <SectionPanel title="Admin settings">
        <SidebarContent ref={revealBots}>
          <SidebarGroup>
            <SidebarMenu>
              <SidebarMenuItem>
                {/*
                 * `activeOptions.exact`, because /admin is a prefix of every other route here and
                 * would otherwise light up on all of them.
                 */}
                <SidebarMenuButton
                  size="page"
                  render={(props) => (
                    <Link
                      {...adminLinkOptions}
                      activeOptions={{ exact: true }}
                      activeProps={{ className: "bg-foreground/5" }}
                      {...props}
                    >
                      Overview
                    </Link>
                  )}
                />
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
          {sections.map((group) => (
            <SidebarGroup key={group.title}>
              <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
              <SidebarMenu className="gap-px">
                {group.items.map((item) => {
                  const count = item.linkOptions.to === APPS_TO ? waiting : 0;
                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton
                        size="page"
                        render={(props) => (
                          <Link
                            {...item.linkOptions}
                            activeProps={{ className: "bg-foreground/5" }}
                            {...props}
                          >
                            <item.icon className="mr-2 h-4 w-4" />
                            {/* Cut short on one line in a narrow sidebar, never wrapped out of the row. */}
                            <span className="min-w-0 truncate">
                              {item.title}
                            </span>
                            {count > 0 ? (
                              <span className="sr-only">
                                , {count} {count === 1 ? "request" : "requests"}{" "}
                                waiting
                              </span>
                            ) : null}
                          </Link>
                        )}
                      />
                      {/* As Settings badges Setup: the count beside the name, read out once in the link. */}
                      {count > 0 ? (
                        <SidebarMenuBadge aria-hidden="true">
                          {count}
                        </SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </SidebarContent>
      </SectionPanel>
    </RailSidebar>
  );
}
