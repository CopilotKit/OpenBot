import type { ComponentProps, ReactNode } from "react";
import { useBeforeCommandNavigate } from "@/components/navigation/command-menu";
import { Sidebar, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

/** A sidebar whose panel folds away while its rail stays in place. */
export function RailSidebar({
  rail,
  children,
  className,
  ...props
}: ComponentProps<typeof Sidebar> & { rail: ReactNode }) {
  const { setOpenMobile } = useSidebar();
  useBeforeCommandNavigate(() => setOpenMobile(false));
  return (
    <Sidebar
      className={cn(
        "overflow-hidden border-sidebar-border in-data-[desktop-titlebar=overlay]:pt-2",
        className,
      )}
      collapsible="icon"
      {...props}
    >
      <div className="flex h-full min-h-0 flex-row" data-desktop-drag="">
        {rail}
        {children}
      </div>
      <SidebarRail />
    </Sidebar>
  );
}
