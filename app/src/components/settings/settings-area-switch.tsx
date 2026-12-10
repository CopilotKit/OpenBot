import { Link } from "@tanstack/react-router";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useNavigationItems } from "@/lib/navigation";

export type SettingsArea = "personal" | "admin";

/**
 * The switch at the top of Settings and Admin, right under Back to app: Personal (your Settings)
 * and Admin, with the one you are in chosen. Moving between the two already worked like a toggle,
 * but nothing on screen showed it (Tyler, #openbot-dogfooding, 2026-12-08), so it is drawn as one,
 * as Hugging Face's settings switch between your account and an organization's.
 *
 * Each side is a page of its own, with an address, drawn as the Bots and Apps pages draw their tabs
 * (`BotsNavigation`, `AppsNavigation`): a tab that is a link, so it opens in a new window too.
 *
 * It is how an admin reaches Admin from the account menu: the menu lists Settings alone, which
 * opens on Personal, and this switch goes to Admin in one press (`StripAccount`).
 *
 * Only for whoever may open Admin, an admin. Anybody else, and anybody whose role is still loading,
 * gets no switch at all: not a lone Personal, not an Admin that leads nowhere. Their Settings
 * sidebar is as it was.
 *
 * In the list, not the header: the header keeps the app sidebar's height (see admin-sidebar.tsx).
 * It sits on the menu's title row, at the right of "Settings" (`MenuSidebarPanel`'s `action`), as
 * the designer drew it (2026-12-10), and goes under the title where the sidebar is too narrow for
 * the two side by side.
 */
export function SettingsAreaSwitch({ area }: { area: SettingsArea }) {
  const navigation = useNavigationItems();
  if (!navigation.some((item) => item.id === "admin")) return null;
  return (
    <nav aria-label="Settings or Admin" className="shrink-0">
      <Tabs value={area}>
        {/*
         * The list's own `muted` track: the menu lies on the page's level (`background`), where
         * it shows, as the Bots and Apps pages' tabs do.
         */}
        <TabsList>
          <TabsTrigger
            nativeButton={false}
            render={<Link to="/settings" />}
            value="personal"
          >
            Personal
          </TabsTrigger>
          <TabsTrigger
            nativeButton={false}
            render={<Link to="/admin" />}
            value="admin"
          >
            Admin
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </nav>
  );
}
