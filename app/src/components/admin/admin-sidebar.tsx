import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import { useAdminSections } from "@/components/admin/admin-sections";
import { IconArrowLeft } from "@/components/icons";
import { CARD_BESIDE_PAGE } from "@/components/layout/section-panel";
import { usePendingRequestCounts } from "@/components/plugins/access-requests";
import { SettingsAreaSwitch } from "@/components/settings/settings-area-switch";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { useBackToApp } from "@/lib/history-trail";
import { managePaths } from "@/lib/manage-paths";
import { cn } from "@/lib/utils";

const appLinkOptions = { to: "/" } satisfies LinkOptions;
/** Admin's Apps page, where requests for apps are answered. */
const APPS_TO = managePaths("team").plugins().to;
const adminLinkOptions = { to: "/admin" } satisfies LinkOptions;

/**
 * Admin's rail: Overview, then the same groups, in the same order, as the overview page. Both draw
 * `useAdminSections()`, because the grouping is the only navigation help this screen offers, and two
 * orderings of the same links is worse than either one.
 */
export function AdminSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const sections = useAdminSections();
  /*
   * Requests waiting for an admin, on Apps, where they are answered. Kept fresh while OpenBot is
   * open by `AccessRequestWatch`, which reads the same list on a timer and on focus.
   */
  const waiting = usePendingRequestCounts()?.total ?? 0;
  // Back to the page Admin was opened from, through Settings too; Home without one.
  const backToApp = useBackToApp();
  return (
    <Sidebar variant="inset" {...props}>
      {/*
       * The list is the left half of the page's card, as a section's panel is in the app
       * (`CARD_BESIDE_PAGE`): only the window's edge is on the sidebar's tint.
       */}
      <div className={cn("flex min-h-0 flex-1 flex-col", CARD_BESIDE_PAGE)}>
        {/*
         * Pinned to the same height as the app sidebar's header. Left to itself this one is 60px
         * against the app's 45px — `p-2` around a `size="lg"` button rather than a fixed height — so
         * the nav list started lower here and the sidebar appeared to shift on the way into Admin.
         *
         * The button takes its default height rather than `h-full`. `h-full` resolves against the
         * parent, which in the app sidebar is a flex row holding a second control and here is not, so
         * the same class produces two different heights.
         */}
        <SidebarHeader className="h-12 p-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                render={(props) => (
                  <Link
                    {...appLinkOptions}
                    {...props}
                    onClick={(event) => {
                      backToApp(event);
                      props.onClick?.(event);
                    }}
                  >
                    <IconArrowLeft className="mr-2 h-4 w-4" />
                    Back to app
                  </Link>
                )}
              />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SettingsAreaSwitch area="admin" />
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
      </div>
      <SidebarRail />
    </Sidebar>
  );
}
