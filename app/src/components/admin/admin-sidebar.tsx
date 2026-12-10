import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import { useAdminSections } from "@/components/admin/admin-sections";
import {
  MenuSidebarBack,
  MenuSidebarNotch,
  MenuSidebarPanel,
  menuSidebarActiveProps,
  menuSidebarButtonClassName,
  menuSidebarGroupClassName,
  menuSidebarLabelClassName,
} from "@/components/layout/menu-sidebar";
import { SIDEBAR_SLAB } from "@/components/layout/sidebar-shell";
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
    // A slab on the window, as the app's sidebar is.
    <Sidebar className={SIDEBAR_SLAB} variant="inset" {...props}>
      {/*
       * On the slab's top row, beside the window's buttons in OpenBot Desktop on macOS, at the same
       * height as Settings'. The button takes its default height rather than `h-full`, which
       * resolves against the parent and so drew two different heights in two shells.
       */}
      <SidebarHeader className="h-12 p-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              className="hover:bg-sidebar-accent"
              render={(props) => (
                <Link
                  {...appLinkOptions}
                  {...props}
                  onClick={(event) => {
                    backToApp(event);
                    props.onClick?.(event);
                  }}
                >
                  <MenuSidebarBack />
                </Link>
              )}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <MenuSidebarPanel
        action={<SettingsAreaSwitch area="admin" />}
        title="Settings"
      >
        <SidebarContent>
          <SidebarGroup className={menuSidebarGroupClassName}>
            <SidebarMenu>
              <SidebarMenuItem>
                <MenuSidebarNotch />
                {/*
                 * `activeOptions.exact`, because /admin is a prefix of every other route here and
                 * would otherwise light up on all of them.
                 */}
                <SidebarMenuButton
                  className={menuSidebarButtonClassName}
                  size="page"
                  render={(props) => (
                    <Link
                      {...adminLinkOptions}
                      activeOptions={{ exact: true }}
                      activeProps={menuSidebarActiveProps}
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
            <SidebarGroup
              className={menuSidebarGroupClassName}
              key={group.title}
            >
              <SidebarGroupLabel className={menuSidebarLabelClassName}>
                {group.title}
              </SidebarGroupLabel>
              <SidebarMenu className="gap-1">
                {group.items.map((item) => {
                  const count = item.linkOptions.to === APPS_TO ? waiting : 0;
                  return (
                    <SidebarMenuItem key={item.title}>
                      <MenuSidebarNotch />
                      <SidebarMenuButton
                        className={menuSidebarButtonClassName}
                        size="page"
                        render={(props) => (
                          <Link
                            {...item.linkOptions}
                            activeProps={menuSidebarActiveProps}
                            {...props}
                          >
                            <item.icon />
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
      </MenuSidebarPanel>
      <SidebarRail />
    </Sidebar>
  );
}
