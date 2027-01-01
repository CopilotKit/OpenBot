import { IconPlugOff } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import {
  counted,
  SettingsLinkRow,
} from "@/components/settings/settings-link-row";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";

/*
 * A CONNECTOR'S OWN PAGE IN THE NEW DESIGN, once the person's account is connected: the account, then
 * which Bots use it and when they ask first, each a page of its own, then Disconnect account. As the
 * design draws Connectors → an app, and as Claude's connector page puts the account above its tools
 * (claude.com/docs, "Use connectors", read 31 Dec 2026).
 */

/**
 * The connected account: the app's mark, and who the account is at the app where it said. The mark
 * sits in the design's app tile (`.brandTile`: 37px, the page's pale fill, the scheme's own corner),
 * the same tile the Connectors list draws.
 */
export function ConnectorAccountRow({
  logo,
  name,
  accountName,
}: {
  logo: string | null | undefined;
  name: string;
  /** Who the account is at the app (an email, a workspace), or nothing where the app didn't say. */
  accountName: string | null | undefined;
}) {
  return (
    <PageSection>
      <PageRows className="mt-0">
        <Item data-connector-account="" size="sm">
          <ItemMedia
            className="size-9.25 shrink-0 items-center justify-center rounded-lg bg-page-pale"
            data-connector-tile=""
          >
            <PluginLogo logo={logo} name={name} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Your account</ItemTitle>
            <ItemDescription>
              {accountName || `Connected to ${name}`}
            </ItemDescription>
          </ItemContent>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * Bot access and Tools, each opening its page. `botCount` is how many of the person's Bots can use
 * the account now, as the server counts them; absent from a server that doesn't say, when the row
 * shows no count rather than a wrong one.
 */
export function ConnectorAccessRows({
  appKey,
  botCount,
}: {
  appKey: string;
  botCount: number | undefined;
}) {
  return (
    <PageSection>
      <PageRows className="mt-0">
        <SettingsLinkRow
          link={{ to: "/connections/$key/bots", params: { key: appKey } }}
          title="Bot access"
          value={botCount === undefined ? undefined : counted(botCount, "Bot")}
        />
        <Separator />
        <SettingsLinkRow
          description="Choose when your Bots ask first."
          link={{ to: "/connections/$key/tools", params: { key: appKey } }}
          title="Tools"
        />
      </PageRows>
    </PageSection>
  );
}

/** Disconnect account, drawn as the design's outline action in the page's danger colour. */
export function DisconnectAccountButton({
  onClick,
  pending,
}: {
  onClick: () => void;
  pending: boolean;
}) {
  return (
    <div className="mt-[30px] flex" data-page-actions="">
      <Button
        className="border-page-danger text-page-danger hover:text-page-danger"
        disabled={pending}
        onClick={onClick}
        type="button"
        variant="outline"
      >
        <IconPlugOff />
        {pending ? "Disconnecting…" : "Disconnect account"}
      </Button>
    </div>
  );
}

/** The way back to a connector's page from one of its pages. */
export function connectorBack(appKey: string, title: string) {
  return {
    label: title,
    linkProps: { to: "/connections/$key" as const, params: { key: appKey } },
  };
}
