import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { nativeShell } from "@/lib/native-shell/shell";
import { useNavigationItems } from "@/lib/navigation";
import { useSettingsItems } from "./settings-sidebar";

/**
 * Settings' other pages, as rows on General, inside the phone app's native shell only: there is no
 * sidebar there to list them (`routes/_authed/settings/route.tsx`). The sidebar's entries, in its
 * order, General left out since this is it. Each page leads back here.
 *
 * Admin is the last row, for an admin. In a browser Admin is a link on the sidebar's strip, under
 * Settings (`SettingsRailLink`). With no sidebar there is no strip: the account menu lists Settings
 * alone (`StripAccount`'s `withSettings`), so without this row an admin in the phone app had no way
 * to Admin at all. A row: the app pushes Admin onto the stack and its Back comes back here.
 */
export function SettingsPageRows() {
  if (!nativeShell()) return null;
  return <SettingsPageRowsList />;
}

function SettingsPageRowsList() {
  const { items, toFix } = useSettingsItems();
  const pages = items.filter((item) => item.linkOptions.to !== "/settings");
  // In the shared navigation list only for whoever may open Admin (`navigationFor`).
  const admin = useNavigationItems().find((item) => item.id === "admin");
  if (pages.length === 0 && !admin) return null;
  return (
    <PageSection title="More settings">
      <PageRows>
        {pages.map((page, index) => (
          <Fragment key={page.title}>
            <Item
              render={(props) => <Link {...page.linkOptions} {...props} />}
              size="sm"
            >
              <ItemMedia variant="icon">
                <page.icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{page.title}</ItemTitle>
              </ItemContent>
              <ItemActions>
                {page.setup && toFix > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {toFix} {toFix === 1 ? "needs" : "need"} setup
                  </span>
                ) : null}
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
            {index !== pages.length - 1 ? <Separator /> : null}
          </Fragment>
        ))}
        {admin ? (
          <>
            {pages.length > 0 ? <Separator /> : null}
            <Item render={(props) => <Link to="/admin" {...props} />} size="sm">
              <ItemMedia variant="icon">
                <admin.icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{admin.label}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}
