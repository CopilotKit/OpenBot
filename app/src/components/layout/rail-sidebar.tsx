import { type ComponentProps, type ReactNode, useState } from "react";
import { useBeforeCommandNavigate } from "@/components/navigation/command-menu";
import { Sidebar, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { useHotkey } from "@/lib/hotkeys/use-hotkey";
import { cn } from "@/lib/utils";

/** A sidebar whose panel folds away while its rail stays in place. */
export function RailSidebar({
  rail,
  children,
  className,
  railHidden = false,
  ...props
}: ComponentProps<typeof Sidebar> & { rail: ReactNode; railHidden?: boolean }) {
  const { setOpenMobile } = useSidebar();
  useBeforeCommandNavigate(() => setOpenMobile(false));
  return (
    <Sidebar
      className={cn(
        "overflow-hidden border-sidebar-border in-data-[desktop-titlebar=overlay]:pt-2",
        railHidden && "group-data-[collapsible=offcanvas]:invisible",
        className,
      )}
      data-rail-hidden={railHidden ? "" : undefined}
      collapsible={railHidden ? "offcanvas" : "icon"}
      {...props}
    >
      <div className="flex h-full min-h-0 flex-row" data-desktop-drag="">
        {railHidden ? null : rail}
        {children}
      </div>
      <SidebarRail />
    </Sidebar>
  );
}

/**
 * In the main workspace, allow the section strip to be hidden independently of the panel.
 * The panel's existing shortcut and open state still work. Narrow windows always keep their
 * navigation sheet; a reload restores the strip so the shortcut cannot strand someone.
 */
export function AppRailSidebar(props: ComponentProps<typeof RailSidebar>) {
  const { isMobile } = useSidebar();
  const [hidden, setHidden] = useState(false);
  useHotkey("toggle-navigation-rail", () => {
    if (!isMobile) setHidden((value) => !value);
  });
  return <RailSidebar {...props} railHidden={hidden && !isMobile} />;
}
