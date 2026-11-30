import { UPDATE_CHANNEL_LABEL } from "@openbot/shared/desktop-updates";
import {
  IconChevronRight,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  desktopAppUpdateQueryOptions,
  desktopUpdateSettingsQueryOptions,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { checkForDesktopUpdate } from "@/lib/desktop/update-dialog";
import { RowMark } from "@/components/layout/row-mark";

export function UpdatesPage() {
  const offer = useQuery(desktopAppUpdateQueryOptions());
  const settings = useQuery(desktopUpdateSettingsQueryOptions());
  if (!desktopShell())
    return (
      <PageShell title="Updates" description="Updates for OpenBot Desktop.">
        <p className="text-muted-foreground">
          Open these settings in OpenBot Desktop.
        </p>
      </PageShell>
    );
  const channel = settings.data?.channel;
  const canChoose =
    settings.data?.previewEligible === true &&
    settings.data.availableChannels.some((value) => value !== "stable");
  return (
    <PageShell
      title="Updates"
      description="Keep OpenBot on this computer up to date."
    >
      <PageSection title="OpenBot Desktop">
        <PageRows>
          <Item size="sm">
            <RowMark>
              <IconInfoCircle className="size-4" />
            </RowMark>
            <ItemContent>
              <ItemTitle>
                {offer.data?.current
                  ? `Version ${offer.data.current}`
                  : "OpenBot Desktop"}
              </ItemTitle>
              {offer.data?.updatesItself === false ? (
                <ItemDescription>
                  Install a released version of OpenBot to get updates.
                </ItemDescription>
              ) : null}
            </ItemContent>
            {offer.data?.updatesItself !== false ? (
              <ItemActions>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void checkForDesktopUpdate()}
                >
                  Check for updates
                </Button>
              </ItemActions>
            ) : null}
          </Item>
          {canChoose ? (
            <>
              <Separator />
              <Item size="sm" render={<Link to="/settings/updates/channel" />}>
                <RowMark>
                  <IconRefresh className="size-4" />
                </RowMark>
                <ItemContent>
                  <ItemTitle>Release channel</ItemTitle>
                  <ItemDescription>
                    {channel === "stable"
                      ? "Tested releases for everyday use."
                      : channel === "nightly"
                        ? "One successful snapshot of main each night."
                        : "Latest successful builds from main."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground">
                    {channel ? UPDATE_CHANNEL_LABEL[channel] : "Stable"}
                  </span>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      {channel && channel !== "stable" ? (
        <PageSection>
          <p className="text-warning">
            You follow main. {UPDATE_CHANNEL_LABEL[channel]} builds can be
            extremely unstable.
          </p>
          <p className="text-muted-foreground">
            Your installed version stays in place until you choose to update.
          </p>
        </PageSection>
      ) : null}
    </PageShell>
  );
}
