import type { ReactNode } from "react";
import { IconChevronLeft } from "@/components/icons";
import { cn } from "@/lib/utils";
import { useShownVersion } from "./openbot-version";
import { SelectionNotch } from "./selection-notch";

/**
 * The parts Settings' and Admin's sidebars share, so the two draw their menus one way.
 *
 * The sidebar is a slab on the window, as the app's is: Back to app on the slab's top row, beside
 * the window's buttons in OpenBot Desktop on macOS, and under it the page's level filling the rest
 * of the slab, with the menu's title, the page's menu in groups and the version at its foot
 * (`MenuSidebarPanel`). The title shares its row with `action`, for an admin the Personal / Admin
 * switch at its right (the designer, 2026-12-10); where the sidebar is too narrow for both, the
 * switch goes under the title rather than cutting it short. The chosen page is marked as the open
 * section is on the app's strip, by a notch at the slab's edge (`MenuSidebarNotch`), and its name
 * is a little heavier.
 */
export function MenuSidebarPanel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-slot="menu-sidebar-panel"
    >
      <div
        className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2"
        data-slot="menu-sidebar-header"
      >
        <h2 className="font-semibold text-base tracking-tight">{title}</h2>
        {action}
      </div>
      {children}
      <MenuSidebarVersion />
    </div>
  );
}

/**
 * The name and version of what this window shows, at the menu's foot: "OpenBot v1.2.11", or
 * OpenBot Desktop's own inside the desktop app (`useShownVersion`). Nothing when there is no
 * version to give, as in development.
 */
function MenuSidebarVersion() {
  const { version, name } = useShownVersion();
  if (!version) return null;
  return (
    <p
      className="shrink-0 truncate px-5 py-4 text-muted-foreground text-xs tabular-nums"
      data-slot="menu-sidebar-version"
    >
      {name} {/^\d/.test(version) ? `v${version}` : version}
    </p>
  );
}

/** Back to app, on the slab's top row: a chevron and the words, as the page's own Back is. */
export function MenuSidebarBack() {
  return (
    <>
      <IconChevronLeft aria-hidden="true" />
      <span className="truncate font-medium">Back to app</span>
    </>
  );
}

/** A group of the menu: 12px in from the panel's edge, its label level with the rows' edge. */
export const menuSidebarGroupClassName = "px-3 py-2";

/** A group's label: a small title in the text's color, over its rows. */
export const menuSidebarLabelClassName =
  "h-7 px-0 font-semibold text-sidebar-foreground";

/**
 * A page in the menu (`SidebarMenuButton size="page"`): an 18px icon, 12px before its name, and the
 * sidebar's hover, a row's whole tint (`sidebar-accent`), as the design draws it. The chosen page has
 * no fill: its notch marks it.
 */
export const menuSidebarButtonClassName =
  "gap-3 hover:bg-sidebar-accent active:bg-sidebar-accent [&_svg]:size-4.5";

/** What the chosen page's link carries (`activeProps`): its name a little heavier. */
export const menuSidebarActiveProps = { className: "font-medium" };

/**
 * The notch beside the chosen page, at the panel's edge. Put inside the page's `SidebarMenuItem`,
 * beside its link: it shows while the link is the current page (`data-status="active"`, which the
 * router sets), so it needs no state of its own.
 */
export function MenuSidebarNotch({ className }: { className?: string }) {
  return (
    <SelectionNotch
      className={cn(
        "absolute -top-2 -left-3 hidden group-has-data-[status=active]/menu-item:block",
        className,
      )}
    />
  );
}
