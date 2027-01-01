import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconApps, IconChevronRight } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { type AppAccess, botAppsQueryOptions } from "@/lib/app-access/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";
import { useFollow } from "./rows";

/*
 * A BOT'S PLUGINS PAGE IN THE SIDE PANEL, as the design draws it: the connectors this Bot uses, under
 * its name, each with the account it uses; then the ones it could use, each with the step that would
 * give it one (Allow access, Connect account, Request access). Every row opens the connector, where
 * that step is taken, so one choice is made in one place from either side.
 */

/** What a connector this Bot doesn't use yet needs next, in the design's words, and where that is. */
export function nextStep(
  app: AppAccess,
  personal: boolean,
): { words: string; link: LinkOptions } {
  const page: LinkOptions = {
    to: "/connections/$key",
    params: { key: app.key },
  };
  if (app.request) return { words: "Requested", link: page };
  if (
    app.state === "disabled" ||
    app.state === "shared_not_connected" ||
    app.state === "shared_not_approved" ||
    app.restrictedBy
  )
    return { words: "Request access", link: page };
  if (
    app.state === "not_connected" ||
    app.state === "reconnect" ||
    app.needsConnect
  )
    return { words: "Connect account", link: page };
  // Connected, and not this Bot's yet: given on the connector's Bot access, one switch a Bot.
  return {
    words: "Allow access",
    link: personal
      ? page
      : { to: "/connections/$key/bots", params: { key: app.key } },
  };
}

/** Whose account a connector this Bot uses goes out on, as its row says it. */
export function accountWords(
  app: AppAccess,
  accountName: string | null | undefined,
): string {
  if (app.account === "shared") return "Shared account";
  if (app.account === "deployment") return "No account needed";
  if (app.accountHolder === "owner") return "The Bot owner's account";
  return accountName || "Your account";
}

export function BotPluginsSections({ agent }: { agent: AgentProfile }) {
  const apps = useQuery(botAppsQueryOptions(agent.id));
  const connections = useQuery(connectionsQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const follow = useFollow();
  if (apps.isPending) return null;
  if (apps.error)
    return (
      <p className="text-page-danger text-sm" role="alert">
        {loadFailure(
          apps.error,
          "Couldn't load this Bot's connectors. Try again in a moment.",
        )}
      </p>
    );
  const personal = capabilities.data?.edition === "personal";
  const accounts = new Map(
    personalConnections(connections.data?.connections ?? []).map((row) => [
      row.serverId,
      row.accountName,
    ]),
  );
  const using = apps.data.filter((app) => app.granted);
  const offered = apps.data.filter((app) => !app.granted);
  return (
    <>
      <PageSection title={agent.name}>
        {using.length === 0 ? (
          <PageEmpty icon={IconApps} title="No connectors yet">
            This Bot has no connected accounts.
          </PageEmpty>
        ) : (
          <PageRows>
            {using.map((app, index) => (
              <Fragment key={app.key}>
                {index > 0 ? <Separator /> : null}
                <ConnectorRow
                  app={app}
                  detail={accountWords(app, accounts.get(app.key))}
                  link={{ to: "/connections/$key", params: { key: app.key } }}
                  onFollow={follow}
                />
              </Fragment>
            ))}
          </PageRows>
        )}
      </PageSection>
      {offered.length > 0 ? (
        <PageSection title="Add connector">
          <PageRows>
            {offered.map((app, index) => {
              const step = nextStep(app, personal);
              return (
                <Fragment key={app.key}>
                  {index > 0 ? <Separator /> : null}
                  <ConnectorRow
                    app={app}
                    detail={step.words}
                    link={step.link}
                    onFollow={follow}
                  />
                </Fragment>
              );
            })}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}

/** One connector: its mark, its name, what it is to this Bot, and the way to it. */
function ConnectorRow({
  app,
  detail,
  link,
  onFollow,
}: {
  app: AppAccess;
  detail: string;
  link: LinkOptions;
  onFollow: () => void;
}) {
  return (
    <Item
      data-app={app.key}
      render={<Link {...link} onClick={onFollow} />}
      size="sm"
    >
      {/* One width for every mark, so each name starts in the same place; centred on the row. */}
      <ItemMedia className="size-6 items-center justify-center self-center">
        <PluginLogo logo={app.logo} name={app.displayName} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{app.displayName}</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="icon-chevron-right size-4 shrink-0 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
