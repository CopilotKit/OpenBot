import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconPlug, IconRobot } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { AppToolRows } from "@/components/manage/app-tool-rows";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  giveBotAppMutationOptions,
  takeBackBotAppMutationOptions,
} from "@/lib/app-access/mutations";
import { giveableAppsQueryOptions } from "@/lib/app-access/queries";
import { appsQueryOptions } from "@/lib/apps/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";
import { readSettled } from "@/lib/settled-read";
import { queryClient } from "@/query-client";
import { connectorBack } from "./connector-access";

/*
 * A CONNECTOR'S TWO PAGES IN THE NEW DESIGN, opened from its page: Bot access (which of your Bots use
 * your account there) and Tools (when your Bots ask first). Each is what the connector page and a
 * Bot's Plugins page already offered, drawn where the design puts it, so one person's choice is made
 * the same way from either side.
 */

/** The connector's name and the person's connection to it, for both pages. */
function useConnector(appKey: string) {
  const apps = useQuery(appsQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const server = apps.data?.find((app) => app.id === appKey);
  const connection = personalConnections(
    connections.data?.connections ?? [],
  ).find((row) => row.serverId === appKey);
  return {
    pending: !readSettled(apps) || !readSettled(connections),
    error: apps.error ?? connections.error,
    server,
    connection,
    title: server?.title ?? appKey,
  };
}

/**
 * Bot access: each of your own Bots with a switch for whether it uses your account at this connector,
 * then any other Bot that uses it because an admin gave it. As a Bot's Plugins page gives one Bot
 * your connectors (`bot-profile/access.tsx`), from the connector's side. A Bot always uses the account
 * of whoever is asking it.
 */
export function ConnectorBotsPage({ appKey }: { appKey: string }) {
  const connector = useConnector(appKey);
  const bots = useQuery(agentListQueryOptions());
  const giveable = useQuery(giveableAppsQueryOptions());
  const [refused, setRefused] = useState<Error | null>(null);
  const back = connectorBack(appKey, connector.title);
  if (connector.pending || bots.isPending || giveable.isPending)
    return (
      <PageShell backButton={back} title="Bot access">
        {null}
      </PageShell>
    );
  const failed = connector.error ?? bots.error ?? giveable.error;
  const using = new Set(connector.connection?.botIds ?? []);
  const mine = (bots.data ?? []).filter((bot) => bot.mine);
  const others = (bots.data ?? []).filter(
    (bot) => !bot.mine && using.has(bot.id),
  );
  const mayGive = (giveable.data ?? []).some((app) => app.key === appKey);
  return (
    <PageShell
      backButton={back}
      description={`Choose which of your Bots can use ${connector.title}. A Bot always uses the account of whoever is asking.`}
      title="Bot access"
    >
      {failed ? (
        <p className="text-page-danger text-sm" role="alert">
          {loadFailure(
            failed,
            "Couldn't load your Bots. Try again in a moment.",
          )}
        </p>
      ) : null}
      {refused ? (
        <p className="text-page-danger text-sm" role="alert">
          {failureSaid(refused)}
        </p>
      ) : null}
      {!connector.connection ? (
        <PageEmpty icon={IconPlug} title="No account connected">
          {`Connect your ${connector.title} account first, then choose the Bots that use it.`}
        </PageEmpty>
      ) : (
        <>
          <PageSection title="Your Bots">
            {mine.length === 0 ? (
              <PageEmpty icon={IconRobot} title="No Bots of your own yet">
                Bots you make can use your connected accounts.
              </PageEmpty>
            ) : (
              <PageRows>
                {mine.map((bot, index) => (
                  <Fragment key={bot.id}>
                    {index > 0 ? <Separator /> : null}
                    <BotAccessRow
                      appKey={appKey}
                      bot={bot}
                      locked={!mayGive}
                      on={using.has(bot.id)}
                      onPress={() => setRefused(null)}
                      onRefused={setRefused}
                      title={connector.title}
                    />
                  </Fragment>
                ))}
              </PageRows>
            )}
          </PageSection>
          {others.length > 0 ? (
            <PageSection
              description="An admin gave these Bots this connector."
              title="Other Bots"
            >
              <PageRows>
                {others.map((bot, index) => (
                  <Fragment key={bot.id}>
                    {index > 0 ? <Separator /> : null}
                    <Item size="sm">
                      <ItemMedia>
                        <BotOrb
                          finish={bot.finish ?? null}
                          name={bot.name}
                          seed={bot.avatarSeed}
                          size={28}
                        />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{bot.name}</ItemTitle>
                      </ItemContent>
                    </Item>
                  </Fragment>
                ))}
              </PageRows>
            </PageSection>
          ) : null}
        </>
      )}
    </PageShell>
  );
}

/**
 * One of your Bots and its switch. Giving a Bot a connector changes what it can reach, so the switch
 * shows the pressed place while the server answers and puts it back on a refusal, which the page
 * says above the list.
 */
function BotAccessRow({
  appKey,
  bot,
  on,
  locked,
  title,
  onPress,
  onRefused,
}: {
  appKey: string;
  bot: AgentProfile;
  on: boolean;
  /** An admin decides which Bots use this connector: drawn, never changed here. */
  locked: boolean;
  title: string;
  onPress: () => void;
  onRefused: (error: Error) => void;
}) {
  const give = useMutation(giveBotAppMutationOptions(queryClient));
  const takeBack = useMutation(takeBackBotAppMutationOptions(queryClient));
  const pending = give.isPending || takeBack.isPending;
  return (
    <Item data-bot={bot.id} size="sm">
      <ItemMedia>
        <BotOrb
          finish={bot.finish ?? null}
          name={bot.name}
          seed={bot.avatarSeed}
          size={28}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{bot.name}</ItemTitle>
        {locked ? (
          <ItemDescription>An admin decides which Bots use it.</ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={`Let ${bot.name} use ${title}`}
          checked={give.isPending ? true : takeBack.isPending ? false : on}
          disabled={pending || locked}
          onCheckedChange={(next) => {
            onPress();
            const variables = { agentId: bot.id, app: appKey };
            if (next) give.mutate(variables, { onError: onRefused });
            else takeBack.mutate(variables, { onError: onRefused });
          }}
        />
      </ItemActions>
    </Item>
  );
}

/** Tools: each of the connector's actions, and when your Bots ask before using it. */
export function ConnectorToolsPage({ appKey }: { appKey: string }) {
  const connector = useConnector(appKey);
  const back = connectorBack(appKey, connector.title);
  if (connector.pending)
    return (
      <PageShell backButton={back} title="Tools">
        {null}
      </PageShell>
    );
  return (
    <PageShell
      backButton={back}
      description="Choose when your Bots ask first."
      title="Tools"
    >
      {connector.error ? (
        <p className="text-page-danger text-sm" role="alert">
          {loadFailure(
            connector.error,
            "Couldn't load this connector. Try again in a moment.",
          )}
        </p>
      ) : !connector.server || connector.server.tools.length === 0 ? (
        <PageEmpty icon={IconPlug} title="No tools yet">
          {`${connector.title} hasn't listed any tools.`}
        </PageEmpty>
      ) : (
        <PageSection>
          {/* The search, then its rows, apart by the design's gap between a field and a list. */}
          <div className="flex flex-col gap-3">
            <AppToolRows
              appId={appKey}
              appName={connector.title}
              levelsFor="me"
              listed={[]}
              personal={false}
            />
          </div>
        </PageSection>
      )}
    </PageShell>
  );
}
