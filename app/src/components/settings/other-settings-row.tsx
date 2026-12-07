import { Link } from "@tanstack/react-router";
import {
  IconArrowRight,
  IconSettings,
  IconShieldLock,
} from "@/components/icons";
import {
  menuSidebarButtonClassName,
  menuSidebarGroupClassName,
} from "@/components/layout/menu-sidebar";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useNavigationItems } from "@/lib/navigation";

const OTHER = {
  admin: { to: "/admin", label: "Go to Admin settings", icon: IconShieldLock },
  settings: {
    to: "/settings",
    label: "Go to your settings",
    icon: IconSettings,
  },
} as const;

/**
 * The row right under Back to app that crosses to the other settings: Settings to Admin, Admin to
 * Settings, at its top. Admin is offered to whoever the account menu offers it to, an admin, so a
 * member never sees it, not even while their role is still loading. Settings is everybody's.
 *
 * In the list, not the header: the header keeps the app sidebar's height (see admin-sidebar.tsx).
 * So it opens the page's menu, under its title, and is drawn as the menu's pages are
 * (`menuSidebarButtonClassName`), with no notch: it leaves for the other settings.
 */
export function OtherSettingsRow({ to }: { to: keyof typeof OTHER }) {
  const navigation = useNavigationItems();
  if (to === "admin" && !navigation.some((item) => item.id === "admin"))
    return null;
  const { label, icon: Icon, ...link } = OTHER[to];
  return (
    <SidebarGroup className={menuSidebarGroupClassName}>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            className={menuSidebarButtonClassName}
            size="page"
            render={(props) => (
              <Link {...link} {...props}>
                <Icon />
                <span className="min-w-0 truncate">{label}</span>
                {/* Back to app's arrow points back; this one points on, to the other settings. */}
                <IconArrowRight className="ml-auto" />
              </Link>
            )}
          />
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
