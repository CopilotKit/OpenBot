import { Link } from "@tanstack/react-router";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

/**
 * Action permissions, on a connector's admin page, above its actions: who the settings here are for
 * (everyone's Bots), whether the connector is read-only, and the way to review turning that on or
 * off. Read only is kept apart from each action's own setting: turning it off brings back whatever
 * each action had.
 *
 * Drawn only where the server says whether the connector is read-only (`organizationReadOnly`): an
 * older server has no read-only to review.
 */
export function ActionPermissionsSection({
  appId,
  readOnly,
}: {
  appId: string;
  readOnly: boolean;
}) {
  return (
    <PageSection title="Action permissions">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Applies to</ItemTitle>
          </ItemContent>
          <ItemActions>
            <span className="text-muted-foreground text-sm">
              Everyone's Bots
            </span>
          </ItemActions>
        </Item>
        <Separator />
        <Item data-read-only={readOnly ? "on" : "off"} size="sm">
          <ItemContent>
            <ItemTitle>
              {readOnly ? "Read only · On" : "Read only · Off"}
            </ItemTitle>
            <ItemDescription className="line-clamp-none">
              {readOnly
                ? "New actions are blocked unless confirmed read-only."
                : "Bots can use each action as its own setting allows."}
            </ItemDescription>
          </ItemContent>
          <ItemActions className="flex-wrap justify-end">
            {/* A link that looks like a button: it goes to the review's own screen, so it is a link to assistive technology too. */}
            <Link
              className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
              params={{ key: appId }}
              to="/admin/plugins/$key/read-only"
            >
              {readOnly
                ? "Review turning off read-only"
                : "Review read-only setting"}
            </Link>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
